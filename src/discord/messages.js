'use strict';

const { DEFAULT_SYSTEM_PROMPT, OWNER_IMPERSONATOR_CONTEXT, OWNER_SESSION_CONTINUATION_CONTEXT, OWNER_VERIFIED_CONTEXT, withContextNote } = require('../ai/persona');
const { buildProviderModelPlan, generateWithFallback } = require('../ai/router');
const { conversations } = require('../core/conversations');
const { OWNER_ID, isOwnerSessionActive, markOwnerRecognized, ownerTriggerRegex } = require('../core/owner');
const { splitMessage, stripBotMention } = require('../core/text');
const { createQuotaNotifier } = require('./quotaNotice');
const { blocklist, modelConfig, responders } = require('../storage/state');

/* =========================================================================
 * MESSAGE HANDLER
 * Urutan: bot guard → blocklist gate → owner recognition → auto-responder →
 *         AI (mention / prefix) dengan rate limiting.
 * Ini menyambungkan komponen yang sebelumnya dideklarasikan tanpa dipanggil.
 * ========================================================================= */
// Batasi panjang snippet supaya tidak boros token kalau balasan bot sebelumnya panjang.
const REPLIED_BOT_CONTEXT_MAX_CHARS = 500;

/**
 * fetchRepliedBotContext — kalau pesan user ini adalah REPLY ke pesan BOT
 * (bukan ke user lain — itu sengaja tidak dibaca, berisiko salah tafsir),
 * ambil isi pesan yang di-reply itu supaya AI tahu topik yang disambung.
 *
 * Cuma 1 potongan pesan spesifik, BUKAN seluruh riwayat percakapan pemilik
 * asli balasan itu — jadi tidak membocorkan riwayat penuh user lain, cuma
 * "mengingatkan" AI apa yang baru saja dia sendiri katakan di pesan itu.
 * Gagal fetch (pesan dihapus dll) -> return null, tidak menghentikan alur.
 */
async function fetchRepliedBotContext(message, client) {
  if (!message.reference?.messageId) return null;
  try {
    const replied = await message.channel.messages.fetch(message.reference.messageId);
    if (replied.author.id !== client.user.id) return null; // cuma reply ke bot sendiri
    const snippet = replied.content.slice(0, REPLIED_BOT_CONTEXT_MAX_CHARS);
    return `User ini me-reply pesanmu sebelumnya (ke orang lain, BUKAN riwayat percakapan user ini sendiri): "${snippet}". Sambungkan topiknya kalau relevan, jangan anggap ini riwayat pribadi user ini.`;
  } catch (err) {
    console.warn(`[Reply Context] Gagal fetch pesan yang di-reply: ${err.message}`);
    return null;
  }
}

function registerMessageHandler(client, providers, config) {
  const { prefix, systemPrompt, wordFilter, policy, usage } = config;
  if (!policy) throw new Error('registerMessageHandler: policy wajib diisi');
  if (!usage) throw new Error('registerMessageHandler: usage wajib diisi');
  const quotaNotifier = config.quotaNotifier || createQuotaNotifier();
  const effectiveSystemPrompt = systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT;

  client.on('messageCreate', async (message) => {
    // Filter kata terlarang berjalan PERTAMA: pesan yang dihapus tidak boleh dijawab AI.
    if (wordFilter && await wordFilter.screen(message)) return;
    try {
      if (message.author.bot) return;

      // ── Blocklist gate: user diblokir tidak bisa pakai fitur AI ──
      if (blocklist[message.author.id]) return;

      const raw    = message.content;
      const rawLow = raw.trim().toLowerCase();

      // ── Owner recognition: validasi ID, BUKAN validasi teks ──
      // Trigger phrase memicu AI untuk SIAPA PUN yang mengetiknya; yang berbeda
      // hanyalah konteks yang disuntikkan ke system prompt tergantung apakah
      // pengirimnya benar-benar cocok dengan OWNER_ID.
      const isOwnerTrigger = ownerTriggerRegex.test(raw);
      const isRealOwner    = message.author.id === OWNER_ID;

      let ownerContextNote = null;
      if (isOwnerTrigger) {
        if (isRealOwner) {
          markOwnerRecognized(message.guildId);
          ownerContextNote = OWNER_VERIFIED_CONTEXT;
        } else {
          ownerContextNote = OWNER_IMPERSONATOR_CONTEXT; // sesi TIDAK diaktifkan
        }
      } else if (isRealOwner && isOwnerSessionActive(message.guildId)) {
        // Owner asli, tanpa trigger baru, tapi sesi sebelumnya masih aktif (TTL).
        ownerContextNote = OWNER_SESSION_CONTINUATION_CONTEXT;
      }

      // ── Auto-responder: "Ovelia <trigger>" ──
      if (rawLow.startsWith('ovelia ')) {
        const trigger = rawLow.slice('ovelia '.length).trim();
        if (trigger && responders[trigger] !== undefined) {
          await message.channel.send(responders[trigger]);
          return;
        }
      }

      // ── AI: bot mention, command prefix, ATAU trigger owner/impersonator ──
      const isMentioned = message.mentions.has(client.user.id);
      const isCommand    = rawLow.startsWith(prefix.toLowerCase());
      if (!isMentioned && !isCommand && !isOwnerTrigger) return;

      if (providers.length === 0) {
        await message.reply('⚠️ No AI providers are configured right now.');
        return;
      }

      // Gerbang kebijakan tunggal: konteks server, kill switch, tier, batas pemakaian.
      // Owner dikenali lewat ID (isRealOwner), bukan klaim teks.
      const decision = policy.evaluate({ guildId: message.guildId, userId: message.author.id, isOwner: isRealOwner });
      if (!decision.allowed) {
        if (!decision.silent) await message.reply(decision.message);
        return;
      }

      let userMessage = raw;
      if (isCommand)        userMessage = userMessage.slice(prefix.length).trim();
      else if (isMentioned) userMessage = stripBotMention(userMessage, client.user.id);
      else                  userMessage = raw.trim(); // trigger phrase murni, tanpa mention/prefix

      if (!userMessage) {
        await message.reply('Halo! Ada yang bisa dibantu? Tulis pertanyaanmu ya 🙂');
        return;
      }

      await message.channel.sendTyping();
      const typingInterval = setInterval(() => message.channel.sendTyping().catch(() => {}), 8000);

      try {
        const replyContext = await fetchRepliedBotContext(message, client);
        const callSystemPrompt = withContextNote(effectiveSystemPrompt, [ownerContextNote, replyContext]);
        const enabled = providers.filter((p) => !decision.disabledProviders.includes(p.type));
        if (enabled.length === 0) {
          await message.reply('⚠️ Tidak ada provider AI yang aktif saat ini.');
          return;
        }
        const plan = buildProviderModelPlan(enabled, modelConfig);

        if (plan.length === 0) {
          await message.reply('⚠️ Tidak ada model yang bisa dicoba (cek PROVIDER_MODEL_TIERS / provider terkonfigurasi).');
          return;
        }

        // Kuota dipesan atomik SEBELUM provider dipanggil. Ditolak = provider tidak dipanggil dan tidak memakai kuota.
        const reservation = usage.reserve({
          guildId: message.guildId, userId: message.author.id, guildTier: decision.guildTier, userTier: decision.userTier,
          entry: isCommand ? 'prefix' : isMentioned ? 'mention' : 'trigger',
        });
        if (!reservation.ok) {
          await quotaNotifier.notify(message, reservation.reason);
          return;
        }

        const attemptLog = []; // hanya metadata percobaan (tanpa isi pesan/jawaban)
        let result;
        try {
          result = await generateWithFallback(
            plan, callSystemPrompt,
            conversations.get(message.channel.id, message.author.id), userMessage,
            ({ providerId: pid, modelId: mid, attempt, error }) => {
              if (error) {
                console.warn(`[AI] Attempt #${attempt} via \"${pid}/${mid}\" failed${error.status ? ` [HTTP ${error.status}]` : ''}: ${error.message}`);
                const last = attemptLog[attemptLog.length - 1];
                if (last) { last.ok = false; last.status = error.status || error.code || 'error'; }
              } else {
                console.log(`[AI] Attempt #${attempt} using \"${pid}/${mid}\"`);
                attemptLog.push({ provider: pid, model: mid, ok: true });
              }
            },
            { beforeAttempt: policy.gate(decision) }
          );
        } catch (err) {
          usage.settle(reservation, {
            dispatched: attemptLog.length > 0, success: false, attempts: attemptLog.length, attemptLog,
            reason: err?.code === 'AI_BLOCKED' ? 'blocked' : 'all_failed',
          });
          throw err;
        }
        const { text, providerId, modelId } = result;
        usage.settle(reservation, {
          dispatched: true, success: true, provider: providerId, model: modelId, attempts: attemptLog.length, attemptLog,
        });

        conversations.append(message.channel.id, message.author.id, userMessage, text);
        for (const chunk of splitMessage(text)) await message.reply(chunk);
        console.log(`[AI] Answered using: ${providerId}/${modelId}`);
      } finally {
        clearInterval(typingInterval);
      }

    } catch (error) {
      if (error?.code === 'AI_BLOCKED') {
        await message.reply(error.message).catch(() => {});
        return;
      }
      console.error('[MessageHandler] Error:', error);
      await message.reply('Maaf, semua layanan AI sedang bermasalah. Coba lagi beberapa saat ya 🙏').catch(() => {});
    }
  });
}

module.exports = {
  registerMessageHandler,
};
