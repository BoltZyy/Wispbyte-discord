'use strict';

const { PROVIDER_MODEL_TIERS, getModelCapabilities, getModelTier } = require('./models');

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * buildProviderModelPlan — susun urutan percobaan (provider, model) flat.
 *
 * Kalau ada override manual dari /model (activeSelection):
 *   1. Provider yang dipilih owner dipindah ke urutan PALING DEPAN.
 *   2. Model yang dipilih owner dipindah ke urutan PALING DEPAN di provider itu.
 *   -> Kombinasi ini = Attempt #1 sesuai requirement "owner pick jadi attempt
 *      pertama", TANPA mematikan sisa fallback chain (model lain di provider
 *      yang sama, lalu provider lain, tetap dicoba kalau Attempt #1 gagal).
 *
 * Kalau tidak ada override (activeSelection null): provider SELAIN OpenRouter
 * di-shuffle untuk load balancing antar API key (mis. gemini-1, gemini-2, groq-1
 * — kalau satu gagal, sisanya tetap dicoba dalam urutan acak). OpenRouter selalu
 * di belakang. Tiap provider mencoba model-nya sesuai urutan di
 * PROVIDER_MODEL_TIERS.
 */
// Provider yang selalu dicoba paling akhir (di belakang provider lain), kecuali
// dipilih eksplisit lewat /model set.
const LAST_RESORT_PROVIDER_TYPES = new Set(['openrouter']);

/**
 * Menyaring rencana untuk permintaan bergambar: hanya entri yang kemampuannya DITANDAI vision dan
 * yang batas jumlah/total byte-nya cukup. imageCount 0 = tidak menyaring. Setiap entri diberi flag `vision`.
 */
function filterPlanForImages(plan, { imageCount = 0, imageBytes = 0 } = {}) {
  const annotated = plan.map((e) => ({ ...e, vision: getModelCapabilities(e.provider.type, e.modelId).vision }));
  if (!(imageCount > 0)) return annotated;
  return annotated.filter((e) => {
    const caps = getModelCapabilities(e.provider.type, e.modelId);
    return caps.vision && imageCount <= caps.maxImages && imageBytes <= caps.maxTotalBytes;
  });
}

// Urutan kelas model yang dicoba lebih dulu per kategori. 'general' TIDAK diurutkan ulang (perilaku lama).
const CATEGORY_TIER_ORDER = Object.freeze({
  simple:  ['light', 'standard', 'strong'],
  complex: ['strong', 'standard', 'light'],
  coding:  ['strong', 'standard', 'light'],
  vision:  ['strong', 'standard', 'light'],
});

/**
 * Mengurutkan ulang rencana yang SUDAH diizinkan berdasarkan kategori. Tidak pernah menambah/menghapus entri,
 * tidak menyentuh izin/kuota/kapabilitas. Pengurutan stabil (acak antar-provider tetap terjaga dalam satu kelas);
 * OpenRouter tetap pilihan terakhir; override manual dihormati (tidak diurutkan ulang).
 */
function routePlanByCategory(plan, category, { enabled = true, manual = false } = {}) {
  const order = CATEGORY_TIER_ORDER[category];
  if (!enabled || manual || !order) return plan;
  const rank = (e) => { const i = order.indexOf(getModelTier(e.provider.type, e.modelId)); return i === -1 ? order.length : i; };
  const main = plan.filter((e) => !LAST_RESORT_PROVIDER_TYPES.has(e.provider.type));
  const last = plan.filter((e) => LAST_RESORT_PROVIDER_TYPES.has(e.provider.type));
  return [...main.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map((x) => x.e), ...last];
}

function buildProviderModelPlan(providers, activeSelection, imageConstraints) {
  const plan = [];
  const orderedProviders = [
    ...shuffle(providers.filter((p) => !LAST_RESORT_PROVIDER_TYPES.has(p.type))),
    ...providers.filter((p) => LAST_RESORT_PROVIDER_TYPES.has(p.type)),
  ];

  if (activeSelection?.activeProviderType) {
    const idx = orderedProviders.findIndex((p) => p.type === activeSelection.activeProviderType);
    if (idx > 0) {
      const [picked] = orderedProviders.splice(idx, 1);
      orderedProviders.unshift(picked);
    }
  }

  for (const provider of orderedProviders) {
    const tier = PROVIDER_MODEL_TIERS[provider.type] || {};
    const autoModels = (tier.models || []).map((m) => m.id);
    let modelOrder = autoModels;

    if (activeSelection?.activeProviderType === provider.type && activeSelection.activeModelId) {
      // Model yang dipilih boleh berasal dari "models" (auto) ATAU "manualOnly"
      // — keduanya sah dipilih manual. Kalau dari manualOnly, dia HANYA jadi
      // Attempt #1 di sini (di-prepend), TIDAK ikut masuk ke autoModels untuk
      // percobaan berikutnya — jadi model boros-token tetap tidak pernah
      // otomatis dicoba berulang di luar pilihan eksplisit owner.
      const manualModelIds = (tier.manualOnly || []).map((m) => m.id);
      const isKnownModel = autoModels.includes(activeSelection.activeModelId) || manualModelIds.includes(activeSelection.activeModelId);

      if (isKnownModel) {
        modelOrder = [
          activeSelection.activeModelId,
          ...autoModels.filter((m) => m !== activeSelection.activeModelId),
        ];
      }
    }

    for (const modelId of modelOrder) plan.push({ provider, modelId });
  }

  return imageConstraints ? filterPlanForImages(plan, imageConstraints) : plan;
}

// Batas waktu fallback (ms), bisa di-override lewat env.
//  - AI_ATTEMPT_TIMEOUT_MS : batas satu percobaan (provider/model)
//  - AI_TOTAL_TIMEOUT_MS   : batas total seluruh rantai fallback per pesan
const AI_ATTEMPT_TIMEOUT_MS = Math.max(1000, Number(process.env.AI_ATTEMPT_TIMEOUT_MS) || 20000);
const AI_TOTAL_TIMEOUT_MS   = Math.max(AI_ATTEMPT_TIMEOUT_MS, Number(process.env.AI_TOTAL_TIMEOUT_MS) || 60000);
// Batas jumlah percobaan provider per pesan (biaya terbatas). Override: AI_MAX_ATTEMPTS.
const AI_MAX_ATTEMPTS = Math.max(1, Math.floor(Number(process.env.AI_MAX_ATTEMPTS)) || 8);

/**
 * isKeyError — true kalau error menandakan API key provider bermasalah
 * (key salah/kedaluwarsa/dicabut), bukan masalah satu model atau permintaan.
 *   - HTTP 401 selalu dianggap masalah key.
 *   - HTTP 400/403 hanya jika pesannya menyebut "API key" / API_KEY_INVALID
 *     (Gemini membalas 400 untuk key salah; 400/403 lain bisa spesifik-model).
 *   - Timeout dan 429 (rate limit) BUKAN masalah key.
 */
function isKeyError(error) {
  const status = error?.status;
  if (status === 401) return true;
  if (status === 400 || status === 403) return /api[_ ]?key/i.test(String(error?.message ?? ''));
  return false;
}

/**
 * generateWithFallback — coba tiap (provider, model) di `plan` SEKALI, berurutan.
 *
 * Batas (tidak ada retry tanpa akhir):
 *   - Tiap entri plan dicoba maksimal 1x; timeout, rate limit (429), maupun
 *     error lain langsung lanjut ke entri berikutnya, tidak diulang.
 *   - Tiap percobaan dibatasi attemptTimeoutMs dan dibatalkan lewat AbortSignal.
 *   - Seluruh rantai dibatasi totalTimeoutMs.
 *   - SDK Groq/OpenRouter dibuat dengan maxRetries: 0 supaya tidak ada retry
 *     tersembunyi di dalamnya.
 *   - Kalau satu percobaan gagal karena API key bermasalah (lihat isKeyError),
 *     sisa model milik provider yang sama dilewati — key-nya sama, pasti gagal.
 */
async function generateWithFallback(plan, systemPrompt, history, userMessage, onAttempt, options = {}) {
  const attemptTimeoutMs = options.attemptTimeoutMs ?? AI_ATTEMPT_TIMEOUT_MS;
  const totalTimeoutMs   = options.totalTimeoutMs   ?? AI_TOTAL_TIMEOUT_MS;
  const maxAttempts      = options.maxAttempts      ?? AI_MAX_ATTEMPTS;
  const health           = options.health;          // opsional: circuit breaker (src/ai/health.js)
  let skippedByHealth = 0;
  const deadline = Date.now() + totalTimeoutMs;
  const errors = [];
  const badKeyProviders = new Set();
  let attemptNo = 0;

  for (let i = 0; i < plan.length; i++) {
    if (badKeyProviders.has(plan[i].provider.id)) continue;
    if (options.images?.length && !plan[i].vision) continue; // gambar TIDAK PERNAH dikirim ke model non-vision
    if (health && !health.isAvailable(plan[i].provider.id, plan[i].modelId)) { skippedByHealth++; continue; }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      errors.push({ providerId: '-', modelId: '-', error: new Error(`batas total ${totalTimeoutMs}ms tercapai sebelum percobaan #${attemptNo + 1}`) });
      break;
    }

    const { provider, modelId } = plan[i];
    // Gerbang (kill switch / provider nonaktif) SEBELUM percobaan. Melempar = hentikan seluruh rantai;
    // false = lewati entri ini. Percobaan yang sudah berjalan tidak dibatalkan oleh gerbang.
    if (options.beforeAttempt && options.beforeAttempt({ provider, modelId }) === false) continue;
    if (attemptNo >= maxAttempts) {
      errors.push({ providerId: '-', modelId: '-', error: new Error(`batas ${maxAttempts} percobaan per pesan tercapai`) });
      break;
    }
    attemptNo++;
    const timeoutMs  = Math.min(attemptTimeoutMs, remaining);
    const controller = new AbortController();
    let timer;

    try {
      if (onAttempt) onAttempt({ providerId: provider.id, modelId, attempt: attemptNo });

      const work = (async () => provider.generateReply(
        systemPrompt, history, userMessage, modelId, { signal: controller.signal, images: options.images },
      ))();
      work.catch(() => {}); // cegah unhandledRejection kalau work gagal setelah timeout

      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const e = new Error(`timeout setelah ${timeoutMs}ms`);
          e.cutShort = timeoutMs < attemptTimeoutMs; // dipotong sisa waktu total, bukan salah provider
          reject(e);
          controller.abort();
        }, timeoutMs);
      });

      const text = await Promise.race([work, timeout]);
      if (health) health.recordSuccess(provider.id, modelId);
      return { text, providerId: provider.id, modelId };
    } catch (error) {
      errors.push({ providerId: provider.id, modelId, error });
      if (health && !error.cutShort) health.recordFailure(provider.id, modelId, error);
      if (onAttempt) onAttempt({ providerId: provider.id, modelId, attempt: attemptNo, error });
      if (isKeyError(error)) {
        badKeyProviders.add(provider.id);
        const skipped = plan.slice(i + 1).filter((x) => x.provider.id === provider.id).length;
        if (skipped > 0) console.warn(`[AI] API key "${provider.id}" bermasalah — melewati ${skipped} model lain milik provider ini.`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (errors.length === 0) {
    if (skippedByHealth > 0) {
      const e = new Error('Semua provider yang tersedia sedang cooldown (circuit breaker).');
      e.code = 'AI_UNAVAILABLE';
      throw e;
    }
    throw new Error('No provider/model succeeded (empty plan — cek konfigurasi provider & PROVIDER_MODEL_TIERS).');
  }
  throw new Error(`All AI provider/model combinations failed. Details: ${errors.map((e) => `${e.providerId}/${e.modelId}: ${e.error.message}`).join(' | ')}`);
}

module.exports = {
  buildProviderModelPlan,
  generateWithFallback,
  filterPlanForImages,
  routePlanByCategory,
  isKeyError,
};
