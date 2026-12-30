'use strict';

/* =========================================================================
 * KILL SWITCH — state AI global, disimpan di SQLite (scope `_system`):
 *   ai.mode            normal | pause | public_shutdown | global_shutdown
 *   provider.disabled  array tipe provider yang dinonaktifkan
 * State DIBACA dari database setiap kali diperlukan (bukan cache), sehingga
 * restart tidak mengaktifkan AI kembali. Kalau database tidak bisa dibaca,
 * getMode melempar error -> pemanggil harus gagal-tertutup.
 * ========================================================================= */
const SYSTEM_SCOPE = '_system';
const MODES = Object.freeze(['normal', 'pause', 'public_shutdown', 'global_shutdown']);
const PROVIDER_TYPES = Object.freeze(['gemini', 'groq', 'openrouter']);

function createKillSwitch({ storage }) {
  function db() {
    if (!storage) throw new Error('database tidak tersedia');
    return storage;
  }

  function getMode() {
    const mode = db().settings.get(SYSTEM_SCOPE, 'ai.mode', 'normal');
    if (!MODES.includes(mode)) throw new Error(`mode AI tidak dikenal: ${String(mode).slice(0, 40)}`);
    return mode;
  }

  function getDisabledProviders() {
    const list = db().settings.get(SYSTEM_SCOPE, 'provider.disabled', []);
    if (!Array.isArray(list)) throw new Error('daftar provider nonaktif rusak');
    return list;
  }

  function setMode(mode, { actorId, reason = null } = {}) {
    if (!MODES.includes(mode)) throw new RangeError(`mode tidak dikenal: ${mode}`);
    const s = db();
    const from = getMode();
    s.db.transaction(() => {
      s.settings.set(SYSTEM_SCOPE, 'ai.mode', mode);
      s.audit.log({ guildId: SYSTEM_SCOPE, action: 'ai_mode', actorId, reason, details: { from, to: mode } });
    });
    return { from, to: mode };
  }

  function setProviderEnabled(type, enabled, { actorId, reason = null } = {}) {
    if (!PROVIDER_TYPES.includes(type)) throw new RangeError(`provider tidak dikenal: ${type}`);
    const s = db();
    const current = getDisabledProviders();
    const next = enabled ? current.filter((t) => t !== type) : [...new Set([...current, type])];
    s.db.transaction(() => {
      s.settings.set(SYSTEM_SCOPE, 'provider.disabled', next);
      s.audit.log({ guildId: SYSTEM_SCOPE, action: 'ai_provider', actorId, reason, details: { provider: type, enabled } });
    });
    return next;
  }

  return { MODES, PROVIDER_TYPES, getMode, getDisabledProviders, setMode, setProviderEnabled };
}

module.exports = { createKillSwitch, MODES, PROVIDER_TYPES, SYSTEM_SCOPE };
