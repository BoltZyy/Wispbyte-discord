'use strict';

/* =========================================================================
 * POLICY EVALUATOR — satu pintu untuk semua jalur AI (mention, prefix, trigger owner).
 * Urutan: konteks (server) -> kill switch -> tier server -> batas per pengguna.
 * Guild tier:  owner (OWNER_GUILD_ID) | authorized | public (default) | disabled (AI mati, termasuk Trusted)
 *               authorized/disabled/public dibaca dari tabel guilds.
 * User tier:   owner (OWNER_ID) | trusted (daftar di database) | member. Batas per menit per tier.
 * Kuota harian dan batas global ada di src/ai/usage.js (dipesan setelah keputusan ini, sebelum provider).
 * ========================================================================= */
const { TERMS_VERSION, PRIVACY_VERSION } = require('../core/legal');
const WINDOW_MS = 60 * 1000;

const MESSAGES = Object.freeze({
  dm: '⚠️ Layanan AI hanya tersedia di dalam server.',
  consent: '📜 Sebelum memakai fitur AI, baca dan setujui ketentuannya dengan perintah /terms.\n📜 Before using AI features, read and accept the terms with /terms.',
  db: '⚠️ Layanan AI sementara tidak tersedia. Coba lagi nanti.',
  pause: '⏸️ Layanan AI sedang dijeda oleh pengembang. Coba lagi nanti.',
  publicShutdown: '🔒 Layanan AI untuk server publik sedang dihentikan sementara.',
  globalShutdown: '🛑 Layanan AI sedang dihentikan oleh pengembang.',
});

function intFromEnv(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** Error khusus: jalur AI harus dihentikan. Dibedakan dari error provider biasa. */
function blockedError(message) {
  const err = new Error(message);
  err.code = 'AI_BLOCKED';
  return err;
}

function createPolicy({ storage, killSwitch, trusted = null, ownerGuildId, env = process.env, now = Date.now, requireConsent = true }) {
  const limits = {
    owner: intFromEnv(env.OWNER_USER_RPM, 60),
    trusted: intFromEnv(env.TRUSTED_USER_RPM, 30),
    member: intFromEnv(env.PUBLIC_USER_RPM, 2),
  };
  // PUBLIC_ACCESS=0 menutup tier public (server tanpa otorisasi jadi diam). Default terbuka = perilaku tahap B-H.
  const publicAccess = /^(1|true|on|yes)$/i.test(String(env.PUBLIC_ACCESS ?? '1'));
  const hits = new Map(); // userId -> timestamp permintaan yang diizinkan (jendela 1 menit)
  let lastSweep = 0;

  function sweep(t) {
    if (t - lastSweep < WINDOW_MS) return;
    lastSweep = t;
    for (const [userId, times] of hits) {
      const fresh = times.filter((x) => t - x < WINDOW_MS);
      if (fresh.length) hits.set(userId, fresh);
      else hits.delete(userId);
    }
  }

  /** true = melewati batas (permintaan ini TIDAK dihitung). */
  function overLimit(userId, limit) {
    const t = now();
    sweep(t);
    const fresh = (hits.get(userId) || []).filter((x) => t - x < WINDOW_MS);
    if (fresh.length >= limit) {
      hits.set(userId, fresh);
      return true;
    }
    fresh.push(t);
    hits.set(userId, fresh);
    return false;
  }

  function guildTier(guildId) {
    if (!storage) throw new Error('database tidak tersedia');
    if (ownerGuildId && String(guildId) === String(ownerGuildId)) return 'owner';
    const row = storage.guilds.get(guildId);
    if (row?.status === 'disabled') return 'disabled';
    if (row?.status === 'authorized') return 'authorized';
    return publicAccess ? 'public' : 'disabled'; // publik ditutup: diperlakukan seperti server nonaktif (diam)
  }

  /** Melempar AI_BLOCKED bila kill switch menolak; mengembalikan daftar provider nonaktif. */
  function checkState(tier) {
    let mode;
    let disabled;
    try {
      mode = killSwitch.getMode();
      disabled = killSwitch.getDisabledProviders();
    } catch {
      throw blockedError(MESSAGES.db); // gagal-tertutup: state tidak terbaca = tidak memanggil provider
    }
    if (mode === 'pause') throw blockedError(MESSAGES.pause);
    if (mode === 'global_shutdown') throw blockedError(MESSAGES.globalShutdown);
    if (mode === 'public_shutdown' && tier === 'public') throw blockedError(MESSAGES.publicShutdown);
    return disabled;
  }

  /**
   * Status persetujuan pengguna untuk fitur AI: 'ok' | 'none' | 'withdrawn' | 'outdated' | 'age' | 'db'.
   * Berlaku untuk SEMUA tier (termasuk owner dan trusted). Fail-closed bila database tidak terbaca.
   */
  function consentStatus(userId) {
    if (!requireConsent) return 'ok';
    try {
      const row = storage.consents.get(String(userId));
      if (!row) return 'none';
      if (row.withdrawnAt) return 'withdrawn';
      if (row.termsVersion !== TERMS_VERSION || row.privacyVersion !== PRIVACY_VERSION) return 'outdated';
      if (!row.age18Confirmed) return 'age';
      return 'ok';
    } catch {
      return 'db';
    }
  }

  /** Keputusan awal sebelum typing/fallback. Tidak melempar. */
  function evaluate({ guildId, userId, isOwner = false }) {
    if (!guildId) return { allowed: false, message: MESSAGES.dm };
    let tier;
    try {
      tier = guildTier(guildId);
    } catch {
      return { allowed: false, message: MESSAGES.db };
    }
    // Server dinonaktifkan: diam (tanpa balasan) agar tidak jadi sumber spam. Berlaku juga untuk Trusted.
    if (tier === 'disabled') return { allowed: false, silent: true, message: null };
    let disabledProviders;
    try {
      disabledProviders = checkState(tier);
    } catch (err) {
      return { allowed: false, message: err.message };
    }
    if (consentStatus(userId) !== 'ok') return { allowed: false, needsConsent: true, message: MESSAGES.consent };
    const userTier = isOwner ? 'owner' : (trusted && trusted.has(userId) ? 'trusted' : 'member');
    const limit = limits[userTier];
    if (overLimit(String(userId), limit)) {
      return { allowed: false, message: `⏳ Terlalu banyak permintaan. Coba lagi sebentar (maks ${limit}x/menit).` };
    }
    return { allowed: true, guildTier: tier, userTier, userId: String(userId), disabledProviders };
  }

  /**
   * Gerbang per percobaan (dipanggil router sebelum setiap provider/model).
   * Melempar AI_BLOCKED = hentikan seluruh rantai; false = lewati entri ini (provider dinonaktifkan).
   */
  function gate(decision) {
    return ({ provider }) => {
      // Penarikan persetujuan di tengah rantai juga menghentikan percobaan berikutnya.
      if (requireConsent && decision.userId && consentStatus(decision.userId) !== 'ok') throw blockedError(MESSAGES.consent);
      const disabled = checkState(decision.guildTier);
      return !disabled.includes(provider.type);
    };
  }

  return { evaluate, gate, limits, publicAccess, consentStatus };
}

module.exports = { createPolicy, MESSAGES };
