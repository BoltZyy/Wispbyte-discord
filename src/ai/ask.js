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
const { buildProviderModelPlan, filterPlanForImages, generateWithFallback, routePlanByCategory } = require('./router');
const { classifyRequest } = require('./classifier');
const { VisionError } = require('./vision');
const { conversations } = require('../core/conversations');
const { createHealth } = require('./health');

const MSG_GENERIC = 'Maaf, semua layanan AI sedang bermasalah. Coba lagi beberapa saat ya 🙏';
const MSG_UNAVAILABLE = '⚠️ Layanan AI sedang pemulihan karena provider bermasalah. Coba lagi sebentar ya 🙏';
const MSG_ATTEMPT_CAP = '⏸️ Anggaran percobaan AI harian bot sudah habis. Coba lagi besok (reset 00:00 UTC).';
const MSG_VISION_OFF = '🖼️ Analisis gambar tidak aktif di server ini. Kirim ulang tanpa gambar.';
const MSG_NO_VISION = '🖼️ Tidak ada model yang mendukung gambar yang aktif saat ini.';
const VISION_WEIGHT = 2; // permintaan bergambar memakai 2 slot kuota (user, server, dan global)
const VISION_GUILD_TIERS = new Set(['owner', 'authorized']); // mati di server public
const MSG_NO_PROVIDER = '⚠️ No AI providers are configured right now.';
const MSG_NO_ACTIVE = '⚠️ Tidak ada provider AI yang aktif saat ini.';
const MSG_NO_MODEL = '⚠️ Tidak ada model yang bisa dicoba (cek PROVIDER_MODEL_TIERS / provider terkonfigurasi).';

// ROUTER_ENABLED=0/false mematikan pengurutan per kategori (perilaku lama: urutan rencana apa adanya).
const ROUTER_ON_BY_DEFAULT = !/^(0|false|off)$/i.test(String(process.env.ROUTER_ENABLED || '1'));

function createAsk({ providers, policy, usage, modelConfig, systemPrompt, health = createHealth(), routerEnabled = ROUTER_ON_BY_DEFAULT, decisions = null, log = console, conv = conversations }) {
  function prepare({ guildId, userId, isOwner = false, channelId, entry, imageCount = 0, userMessage = '' }) {
    if (!providers.length) return { ok: false, message: MSG_NO_PROVIDER };
    const decision = policy.evaluate({ guildId, userId, isOwner });
    if (!decision.allowed) return { ok: false, silent: Boolean(decision.silent), message: decision.message };
    const hasImages = imageCount > 0;
    if (hasImages && !VISION_GUILD_TIERS.has(decision.guildTier)) return { ok: false, message: MSG_VISION_OFF };
    const enabled = providers.filter((p) => !decision.disabledProviders.includes(p.type));
    if (enabled.length === 0) return { ok: false, message: MSG_NO_ACTIVE };
    // Permintaan bergambar: hanya model yang ditandai vision (dan cukup untuk jumlah gambar).
    const basePlan = buildProviderModelPlan(enabled, modelConfig, hasImages ? { imageCount, imageBytes: 0 } : undefined);
    if (basePlan.length === 0) return { ok: false, message: hasImages ? MSG_NO_VISION : MSG_NO_MODEL };
    // Routing lokal: kategori hanya mengubah URUTAN model yang sudah diizinkan (override manual dihormati).
    const { category, reason } = classifyRequest({ userMessage, imageCount });
    const plan = routePlanByCategory(basePlan, category, { enabled: routerEnabled, manual: Boolean(modelConfig?.activeProviderType) });
    log.log(`[Router] kategori=${category} (${reason}) tier=${decision.guildTier}${routerEnabled ? '' : ' [router nonaktif]'}`);
    const weight = hasImages ? VISION_WEIGHT : 1;
    const reservation = usage.reserve({ guildId, userId, entry, guildTier: decision.guildTier, userTier: decision.userTier, weight, imageCount, category });
    if (!reservation.ok) return { ok: false, quota: reservation.reason, weight, message: null };
    return { ok: true, ticket: { decision, plan, basePlan, routerOn: routerEnabled, manual: Boolean(modelConfig?.activeProviderType), reservation, channelId, userId, imageCount, category, done: false } };
  }

  async function run(ticket, { userMessage, getContextNotes = async () => [], loadImages = null }) {
    ticket.done = true;
    const { decision, reservation, channelId, userId } = ticket;
    let { plan } = ticket;
    let attemptStartedAt = Date.now();
    const attemptLog = []; // hanya metadata percobaan: provider, model, hasil. Tanpa isi pesan.
    let images = [];
    let imageBytes = 0;
    let result;
    try {
      if (ticket.imageCount > 0) {
        // Unduhan baru dimulai SETELAH kuota dipesan (tidak bisa dipakai menguras bandwidth).
        images = await loadImages();
        imageBytes = images.reduce((s, i) => s + i.bytes, 0);
        plan = filterPlanForImages(plan, { imageCount: images.length, imageBytes }); // ukuran asli diketahui sekarang
        if (plan.length === 0) throw new VisionError('no_model', '🖼️ Tidak ada model yang bisa memproses gambar sebesar itu saat ini.');
      }
      // Gemini Decisions: hanya tanpa gambar, hanya dalam cakupan, dan tidak pernah melempar.
      // Setiap permintaan selalu menghasilkan SATU status yang bisa dibaca di log (lihat decisionStatus).
      let decisionStatus;
      if (!decisions || !decisions.enabled) {
        decisionStatus = 'off';
      } else if (ticket.imageCount > 0) {
        decisionStatus = 'skip:gambar';
      } else if (!decisions.inScope(decision.guildTier)) {
        decisionStatus = `skip:cakupan(${decision.guildTier})`;
      } else {
        const d = await decisions.classify(userMessage);
        if (d.ok) {
          const agree = d.category === ticket.category;
          usage.bump(agree ? 'agree' : 'differ');
          decisionStatus = `${decisions.mode}:${agree ? 'sepakat' : 'beda'} decision=${d.category} conf=${d.confidence.toFixed(2)}`;
          if (decisions.mode === 'active') {
            plan = routePlanByCategory(ticket.basePlan, d.category, { enabled: ticket.routerOn, manual: ticket.manual });
            decisionStatus += ' (dipakai untuk routing)';
          }
        } else {
          usage.bump('fallback');
          decisionStatus = `fallback:${d.reason}${d.confidence !== undefined ? ` conf=${d.confidence.toFixed(2)}` : ''}`;
        }
      }
      // Satu baris per permintaan: tier, kategori lokal, dan status Decisions (termasuk alasan bila dilewati).
      log.log(`[Decisions] tier=${decision.guildTier} lokal=${ticket.category} status=${decisionStatus}`);

      const notes = await getContextNotes();
      result = await generateWithFallback(
        plan, withContextNote(systemPrompt, notes),
        conv.get(channelId, userId), userMessage,
        ({ providerId: pid, modelId: mid, attempt, error }) => {
          if (error) {
            console.warn(`[AI] Attempt #${attempt} via "${pid}/${mid}" failed after ${Date.now() - attemptStartedAt}ms${error.status ? ` [HTTP ${error.status}]` : ''}: ${error.message}`);
            const last = attemptLog[attemptLog.length - 1];
            if (last) { last.ok = false; last.status = error.status || error.code || 'error'; }
          } else {
            console.log(`[AI] Attempt #${attempt} using "${pid}/${mid}"`);
            attemptLog.push({ provider: pid, model: mid, ok: true });
          }
        },
        {
          beforeAttempt: (attempt) => {
            attemptStartedAt = Date.now();
            const gate = policy.gate(decision)(attempt);
            if (gate === false) return false; // provider dinonaktifkan: dilewati, tidak dihitung
            if (!usage.takeAttempt()) { // anggaran percobaan global habis: hentikan rantai
              throw Object.assign(new Error(MSG_ATTEMPT_CAP), { code: 'AI_BLOCKED' });
            }
            return true;
          },
          health, images: images.length ? images : undefined,
        },
      );
    } catch (err) {
      if (err instanceof VisionError) { // gagal sebelum provider dipanggil: kuota kembali penuh
        usage.settle(reservation, { dispatched: false, success: false, reason: `vision_${err.code}`, imageBytes });
        return { ok: false, message: err.userMessage };
      }
      const blocked = err?.code === 'AI_BLOCKED';
      const unavailable = err?.code === 'AI_UNAVAILABLE'; // semua provider cooldown: tidak ada panggilan, kuota kembali
      usage.settle(reservation, {
        dispatched: attemptLog.length > 0, success: false, attempts: attemptLog.length, attemptLog,
        reason: blocked ? 'blocked' : unavailable ? 'unavailable' : 'all_failed', imageBytes,
      });
      if (!blocked) log.error(`[AI] Permintaan gagal: ${err?.message}`);
      return { ok: false, message: blocked ? err.message : unavailable ? MSG_UNAVAILABLE : MSG_GENERIC };
    }
    usage.settle(reservation, {
      dispatched: true, success: true, provider: result.providerId, model: result.modelId,
      attempts: attemptLog.length, attemptLog, imageBytes,
    });
    // Riwayat hanya menyimpan teks + penanda; isi gambar TIDAK disimpan.
    conv.append(channelId, userId, images.length ? `${userMessage} [+${images.length} gambar]` : userMessage, result.text);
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

module.exports = { createAsk, MSG_GENERIC, VISION_WEIGHT };
