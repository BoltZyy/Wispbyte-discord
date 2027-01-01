'use strict';

/* =========================================================================
 * KESEHATAN PROVIDER + CIRCUIT BREAKER (di memori; reset saat restart).
 * Kunci kesehatan = id provider/key (mis. "gemini-1"); khusus "model tidak tersedia"
 * kuncinya "provider/model". Status: healthy | degraded | cooldown | invalid_credential.
 *  - rate_limit (429)            : cooldown setelah 1 kegagalan, 60 dtk lalu berlipat ganda (maks 15 mnt)
 *  - server (5xx/jaringan/lain)  : cooldown setelah 3 kegagalan beruntun, 30 dtk (maks 5 mnt)
 *  - timeout                     : cooldown setelah 2 kegagalan beruntun, 30 dtk (maks 5 mnt)
 *  - quota (402)                 : cooldown 30 mnt
 *  - invalid_key (401 / "API key"): invalid_credential, 15 mnt
 *  - model_unavailable (404)     : hanya model itu, 10 mnt
 *  - bad_request / safety        : BUKAN masalah provider, tidak dihukum
 * Setelah cooldown habis, satu permintaan berikutnya menjadi "probe": sukses = pulih,
 * gagal = cooldown berikutnya lebih lama. Sukses selalu mereset penghitung.
 * ========================================================================= */
const { isKeyError } = require('./router');

const MIN = 60 * 1000;
const POLICY = Object.freeze({
  rate_limit:        { threshold: 1, base: MIN,      cap: 15 * MIN },
  server:            { threshold: 3, base: 30_000,   cap: 5 * MIN },
  unknown:           { threshold: 3, base: 30_000,   cap: 5 * MIN },
  timeout:           { threshold: 2, base: 30_000,   cap: 5 * MIN },
  quota:             { threshold: 1, base: 30 * MIN, cap: 60 * MIN },
  invalid_key:       { threshold: 1, base: 15 * MIN, cap: 60 * MIN, state: 'invalid_credential' },
  model_unavailable: { threshold: 1, base: 10 * MIN, cap: 60 * MIN, scope: 'model' },
});
const NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);

/** Mengelompokkan error provider. Hanya memakai status/kode/pesan — tidak pernah isi prompt. */
function classify(error) {
  const status = error?.status ?? error?.statusCode ?? error?.response?.status;
  const msg = String(error?.message ?? '');
  if (isKeyError(error)) return 'invalid_key';
  if (/^timeout setelah/i.test(msg) || error?.name === 'AbortError' || status === 408) return 'timeout';
  if (status === 402) return 'quota';
  if (status === 429) return 'rate_limit';
  if (status === 404 || /model.*(not found|does not exist|unavailable|deprecated|decommission)/i.test(msg)) return 'model_unavailable';
  if (/kosong|diblokir|blocked|safety|empty response/i.test(msg)) return 'safety';
  if (status >= 500 && status <= 599) return 'server';
  if (NETWORK_CODES.has(error?.code) || /fetch failed|network|socket hang up/i.test(msg)) return 'server';
  if (status === 400 || status === 403 || status === 422) return 'bad_request';
  return 'unknown';
}

function createHealth({ now = Date.now, log = console } = {}) {
  const entries = new Map(); // kunci -> { failures, level, cooldownUntil, state, lastClass, lastAt }

  const keyFor = (providerId, modelId, klass) => (POLICY[klass]?.scope === 'model' ? `${providerId}/${modelId}` : providerId);

  function isAvailable(providerId, modelId) {
    const t = now();
    for (const key of [providerId, `${providerId}/${modelId}`]) {
      const e = entries.get(key);
      if (e && e.cooldownUntil > t) return false;
    }
    return true;
  }

  function recordSuccess(providerId, modelId) {
    if (entries.delete(providerId)) log.log(`[Health] ${providerId} pulih (healthy).`);
    entries.delete(`${providerId}/${modelId}`);
  }

  /** Mengembalikan kelas error. Error non-provider (bad_request/safety) tidak mengubah status. */
  function recordFailure(providerId, modelId, error) {
    const klass = classify(error);
    const rule = POLICY[klass];
    if (!rule) return klass;
    const key = keyFor(providerId, modelId, klass);
    const t = now();
    const e = entries.get(key) || { failures: 0, level: 0, cooldownUntil: 0, state: 'healthy', lastClass: null, lastAt: 0 };
    e.failures += 1;
    e.lastClass = klass;
    e.lastAt = t;
    if (e.failures >= rule.threshold) {
      const ms = Math.min(rule.cap, rule.base * 2 ** e.level);
      e.level += 1;
      e.failures = 0;
      e.cooldownUntil = t + ms;
      e.state = rule.state || 'cooldown';
      const msg = `[Health] ${key}: ${klass} -> ${e.state} ${Math.round(ms / 1000)} dtk`;
      if (klass === 'invalid_key') log.error(`${msg} (periksa API key provider ini)`);
      else log.warn(msg);
    } else {
      e.state = 'degraded';
    }
    entries.set(key, e);
    return klass;
  }

  function snapshot() {
    const t = now();
    return [...entries.entries()].map(([id, e]) => {
      const remaining = Math.max(0, e.cooldownUntil - t);
      const state = remaining > 0 ? e.state : (e.state === 'degraded' ? 'degraded' : 'probing');
      return { id, state, lastClass: e.lastClass, cooldownRemainingMs: remaining, failures: e.failures };
    });
  }

  function reset() {
    const n = entries.size;
    entries.clear();
    return n;
  }

  return { isAvailable, recordSuccess, recordFailure, snapshot, reset, classify };
}

module.exports = { createHealth, classify, POLICY };
