'use strict';

const { DEFAULT_SYSTEM_PROMPT, OWNER_IMPERSONATOR_CONTEXT, OWNER_SESSION_CONTINUATION_CONTEXT, OWNER_VERIFIED_CONTEXT, withContextNote } = require('../ai/persona');
const { createAsk } = require('../ai/ask');
const { OWNER_ID, isOwnerSessionActive, markOwnerRecognized, ownerTriggerRegex } = require('../core/owner');
const { splitMessage, stripBotMention } = require('../core/text');
const { createQuotaNotifier } = require('./quotaNotice');
const { createVision, VisionError } = require('../ai/vision');
const { triggerAttachments, referencedAttachments } = require('./visionInput');

const DEFAULT_IMAGE_PROMPT = 'Jelaskan gambar ini.';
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
  const vision = config.vision || createVision();
  const effectiveSystemPrompt = systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT;
  // Satu jalur AI untuk semua entry point (lihat src/ai/ask.js). /tanya memakai instance yang sama.
  const ask = config.ask || createAsk({ providers, policy, usage, modelConfig, systemPrompt: effectiveSystemPrompt });

  client.on('messageCreate', async (message) => {
    // Filter kata terlarang berjalan PERTAMA: pesan yang dihapus tidak boleh dijawab AI.
    if (wordFilter && await wordFilter.screen(message)) return;
    let ticket = null;
    try {
      if (message.author.bot) return;

      // ── Blocklist gate: user diblokir tidak bisa pakai fitur AI ──
      if (blocklist[message.author.id]) return;

      const raw    = message.content;
      const rawLow = raw.trim().toLowerCase();

      // ── Owner recognition: validasi ID, BUKAN validasi teks ──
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

      let userMessage = raw;
      if (isCommand)        userMessage = userMessage.slice(prefix.length).trim();
      else if (isMentioned) userMessage = stripBotMention(userMessage, client.user.id);
      else                  userMessage = raw.trim(); // trigger phrase murni, tanpa mention/prefix

      // Gambar: lampiran di pesan ini DAN lampiran pesan yang di-reply (channel yang sama). Hanya daftar;
      // unduhan baru terjadi setelah kuota dipesan.
      let imageRefs = [];
      try {
        const own = vision.refsFromAttachments(triggerAttachments(message));
        const replied = message.reference?.messageId ? vision.refsFromAttachments(await referencedAttachments(message)) : [];
        imageRefs = vision.combine(own, replied);
      } catch (err) {
        if (err instanceof VisionError) {
          await message.reply(err.userMessage);
          return;
        }
        throw err;
      }
      if (!userMessage && imageRefs.length) userMessage = DEFAULT_IMAGE_PROMPT;

      if (!userMessage) {
        await message.reply('Halo! Ada yang bisa dibantu? Tulis pertanyaanmu ya 🙂');
        return;
      }

      // Kebijakan + kuota dipesan di sini (sinkron). Ditolak = provider tidak dipanggil.
      const prep = ask.prepare({
        guildId: message.guildId, userId: message.author.id, isOwner: isRealOwner,
        channelId: message.channel.id, entry: isCommand ? 'prefix' : isMentioned ? 'mention' : 'trigger',
        imageCount: imageRefs.length, userMessage,
      });
      if (!prep.ok) {
        if (prep.quota) await quotaNotifier.notify(message, prep.quota, { weight: prep.weight });
        else if (!prep.silent) await message.reply(prep.message);
        return;
      }
      ticket = prep.ticket;

      try {
        await message.channel.sendTyping();
      } catch (err) {
        ask.abandon(ticket); // kuota dikembalikan: AI belum dipanggil
        throw err;
      }
      const typingInterval = setInterval(() => message.channel.sendTyping().catch(() => {}), 8000);
      try {
        const res = await ask.run(ticket, {
          userMessage,
          getContextNotes: async () => [ownerContextNote, await fetchRepliedBotContext(message, client)],
          loadImages: imageRefs.length ? () => vision.load(imageRefs) : null,
        });
        if (!res.ok) {
          await message.reply(res.message);
          return;
        }
        for (const chunk of splitMessage(res.text)) await message.reply(chunk);
        console.log(`[AI] Answered using: ${res.providerId}/${res.modelId}`);
      } finally {
        clearInterval(typingInterval);
      }

    } catch (error) {
      if (ticket) ask.abandon(ticket);
      if (error?.code === 'AI_BLOCKED') {
        await message.reply(error.message).catch(() => {});
        return;
      }
      console.error('[MessageHandler] Error:', error);
      await message.reply('Maaf, semua layanan AI sedang bermasalah. Coba lagi beberapa saat ya 🙏').catch(() => {});
    }
  });
  return { ask };
}

module.exports = {
  registerMessageHandler,
};
