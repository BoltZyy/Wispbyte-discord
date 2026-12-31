'use strict';

/* =========================================================================
 * JALUR AI TUNGGAL — dipakai `!tanya`/mention/trigger (messages.js) DAN `/tanya`.
 * Tidak ada jalur lain ke provider.
 *   prepare(...) : sinkron. Kebijakan -> provider aktif -> plan model -> pesan slot kuota.
 *                  Ditolak = provider TIDAK dipanggil dan TIDAK memakai kuota.
 *   run(ticket)  : async. Panggil provider lewat fallback, lalu selesaikan reservasi (settle).
 *   abandon(t)   : dipanggil bila run tidak pernah dimulai, agar kuota kembali.
 * ========================================================================= */
const { withContextNote } = require('./persona');
const { buildProviderModelPlan, generateWithFallback } = require('./router');
const { conversations } = require('../core/conversations');
const { createHealth } = require('./health');

const MSG_GENERIC = 'Maaf, semua layanan AI sedang bermasalah. Coba lagi beberapa saat ya 🙏';
const MSG_UNAVAILABLE = '⚠️ Layanan AI sedang pemulihan karena provider bermasalah. Coba lagi sebentar ya 🙏';
const MSG_NO_PROVIDER = '⚠️ No AI providers are configured right now.';
const MSG_NO_ACTIVE = '⚠️ Tidak ada provider AI yang aktif saat ini.';
const MSG_NO_MODEL = '⚠️ Tidak ada model yang bisa dicoba (cek PROVIDER_MODEL_TIERS / provider terkonfigurasi).';

function createAsk({ providers, policy, usage, modelConfig, systemPrompt, health = createHealth(), log = console, conv = conversations }) {
  function prepare({ guildId, userId, isOwner = false, channelId, entry }) {
    if (!providers.length) return { ok: false, message: MSG_NO_PROVIDER };
    const decision = policy.evaluate({ guildId, userId, isOwner });
    if (!decision.allowed) return { ok: false, silent: Boolean(decision.silent), message: decision.message };
    const enabled = providers.filter((p) => !decision.disabledProviders.includes(p.type));
    if (enabled.length === 0) return { ok: false, message: MSG_NO_ACTIVE };
    const plan = buildProviderModelPlan(enabled, modelConfig);
    if (plan.length === 0) return { ok: false, message: MSG_NO_MODEL };
    const reservation = usage.reserve({ guildId, userId, entry, guildTier: decision.guildTier, userTier: decision.userTier });
    if (!reservation.ok) return { ok: false, quota: reservation.reason, message: null };
    return { ok: true, ticket: { decision, plan, reservation, channelId, userId, done: false } };
  }

  async function run(ticket, { userMessage, getContextNotes = async () => [] }) {
    ticket.done = true;
    const { decision, plan, reservation, channelId, userId } = ticket;
    const attemptLog = []; // hanya metadata percobaan: provider, model, hasil. Tanpa isi pesan.
    let result;
    try {
      const notes = await getContextNotes();
      result = await generateWithFallback(
        plan, withContextNote(systemPrompt, notes),
        conv.get(channelId, userId), userMessage,
        ({ providerId: pid, modelId: mid, attempt, error }) => {
          if (error) {
            console.warn(`[AI] Attempt #${attempt} via "${pid}/${mid}" failed${error.status ? ` [HTTP ${error.status}]` : ''}: ${error.message}`);
            const last = attemptLog[attemptLog.length - 1];
            if (last) { last.ok = false; last.status = error.status || error.code || 'error'; }
          } else {
            console.log(`[AI] Attempt #${attempt} using "${pid}/${mid}"`);
            attemptLog.push({ provider: pid, model: mid, ok: true });
          }
        },
        { beforeAttempt: policy.gate(decision), health },
      );
    } catch (err) {
      const blocked = err?.code === 'AI_BLOCKED';
      const unavailable = err?.code === 'AI_UNAVAILABLE'; // semua provider cooldown: tidak ada panggilan, kuota kembali
      usage.settle(reservation, {
        dispatched: attemptLog.length > 0, success: false, attempts: attemptLog.length, attemptLog,
        reason: blocked ? 'blocked' : unavailable ? 'unavailable' : 'all_failed',
      });
      if (!blocked) log.error(`[AI] Permintaan gagal: ${err?.message}`);
      return { ok: false, message: blocked ? err.message : unavailable ? MSG_UNAVAILABLE : MSG_GENERIC };
    }
    usage.settle(reservation, {
      dispatched: true, success: true, provider: result.providerId, model: result.modelId,
      attempts: attemptLog.length, attemptLog,
    });
    conv.append(channelId, userId, userMessage, result.text);
    return { ok: true, text: result.text, providerId: result.providerId, modelId: result.modelId };
  }

  /** Membatalkan reservasi kalau run tidak pernah dimulai (mis. gagal kirim "sedang mengetik"). */
  function abandon(ticket) {
    if (!ticket || ticket.done) return;
    ticket.done = true;
    usage.settle(ticket.reservation, { dispatched: false, reason: 'abandoned' });
  }

  return { prepare, run, abandon, health };
}

module.exports = { createAsk, MSG_GENERIC };
