'use strict';

/* =========================================================================
 * KUOTA & PEMAKAIAN AI. Hari = hari UTC (reset 00:00 UTC = 07:00 WIB).
 *  - Pengguna Owner/Trusted: tanpa kuota harian user/server, tetap kena batas global.
 *  - Anggota server utama (OWNER_GUILD_ID): kuota user terpisah (default 40/hari), tanpa kuota server.
 *  - Server public: user 3/hari, server 10/hari. Server authorized: user 3/hari, server 50/hari (atau ai.dailyLimit).
 *  - Batas global (default 300/hari) berlaku untuk SEMUA, termasuk owner.
 * Kuota dipesan atomik (BEGIN IMMEDIATE) SEBELUM provider dipanggil. Permintaan yang ditolak tidak
 * memakai kuota. Gagal membaca/menulis database = ditolak (fail-closed).
 * ========================================================================= */
const DAY_MS = 24 * 60 * 60 * 1000;
const LEDGER_RETENTION_DAYS = 90;
const COUNTER_RETENTION_DAYS = 7;

function intFromEnv(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

const dayKey = (t) => new Date(t).toISOString().slice(0, 10);

function createUsage({ storage, env = process.env, now = Date.now, log = console }) {
  const cfg = Object.freeze({
    publicUser: intFromEnv(env.PUBLIC_USER_DAILY_LIMIT, 3),
    homeUser: intFromEnv(env.OWNER_GUILD_USER_DAILY_LIMIT, 40),
    publicGuild: intFromEnv(env.PUBLIC_GUILD_DAILY_LIMIT, 10),
    authorizedGuild: intFromEnv(env.AUTHORIZED_GUILD_DAILY_LIMIT, 50),
    global: intFromEnv(env.GLOBAL_DAILY_REQUEST_LIMIT, 300),
  });

  function limitsFor({ guildId, guildTier, userTier }) {
    if (userTier === 'owner' || userTier === 'trusted') return { user: null, guild: null, userScope: null };
    const home = guildTier === 'owner';
    let guild = null;
    if (!home) {
      if (guildTier === 'authorized') {
        const custom = storage.settings.get(guildId, 'ai.dailyLimit', null);
        guild = Number.isInteger(custom) && custom > 0 ? custom : cfg.authorizedGuild;
      } else {
        guild = cfg.publicGuild;
      }
    }
    return { user: home ? cfg.homeUser : cfg.publicUser, userScope: home ? 'user_home' : 'user', guild };
  }

  /** Memesan satu slot. Mengembalikan { ok: true, ...reservation } atau { ok: false, reason: 'user'|'guild'|'global'|'db' }. */
  function reserve({ guildId, userId, entry, guildTier, userTier }) {
    try {
      return storage.db.transaction(() => {
        const t = now();
        const day = dayKey(t);
        const lim = limitsFor({ guildId, guildTier, userTier });
        const repo = storage.usage;
        if (lim.user !== null && repo.count(day, lim.userScope, userId) >= lim.user) return { ok: false, reason: 'user' };
        if (lim.guild !== null && repo.count(day, 'guild', guildId) >= lim.guild) return { ok: false, reason: 'guild' };
        if (repo.count(day, 'global', 'all') >= cfg.global) return { ok: false, reason: 'global' };
        repo.add(day, 'global', 'all', 1);
        if (lim.user !== null) repo.add(day, lim.userScope, userId, 1);
        if (lim.guild !== null) repo.add(day, 'guild', guildId, 1);
        const id = repo.openLedger({
          day, createdAt: t, guildId, userId, entry, guildTier, userTier,
          userScope: lim.userScope, chargedUser: lim.user !== null, chargedGuild: lim.guild !== null,
        });
        return {
          ok: true, id, day, startedAt: t, guildId, userId, userScope: lim.userScope,
          chargedUser: lim.user !== null, chargedGuild: lim.guild !== null,
        };
      });
    } catch (err) {
      log.error(`[Usage] Gagal memesan kuota (AI ditolak, fail-closed): ${err.message}`);
      return { ok: false, reason: 'db' };
    }
  }

  /**
   * Menyelesaikan reservasi (idempoten: hanya baris 'reserved' yang diubah).
   *  - tidak pernah dikirim ke provider -> semua kuota dikembalikan (cancelled)
   *  - terkirim dan berhasil            -> kuota terpakai (success)
   *  - terkirim tetapi semua gagal      -> kuota user/server dikembalikan, kuota global tetap terpakai (failed)
   * Kalau penyelesaian gagal, kuota tetap terpakai (konservatif) dan error dicatat.
   */
  function settle(res, { dispatched = false, success = false, provider = null, model = null, attempts = 0, attemptLog = null, reason = null } = {}) {
    try {
      storage.db.transaction(() => {
        const repo = storage.usage;
        const ledger = repo.getLedger(res.id);
        if (!ledger || ledger.status !== 'reserved') return;
        const status = !dispatched ? 'cancelled' : success ? 'success' : 'failed';
        const refundUserGuild = status !== 'success';
        const refundGlobal = status === 'cancelled';
        if (refundGlobal) repo.add(res.day, 'global', 'all', -1);
        if (refundUserGuild && res.chargedUser) repo.add(res.day, res.userScope, res.userId, -1);
        if (refundUserGuild && res.chargedGuild) repo.add(res.day, 'guild', res.guildId, -1);
        const t = now();
        repo.finishLedger(res.id, {
          status, finishedAt: t, provider, model, attempts, attemptLog, latencyMs: t - res.startedAt, reason,
        });
      });
      return true;
    } catch (err) {
      log.error(`[Usage] Gagal menyelesaikan reservasi #${res.id}: ${err.message} (kuota tetap terpakai)`);
      return false;
    }
  }

  function today() {
    const t = now();
    const day = dayKey(t);
    const globalUsed = storage.usage.count(day, 'global', 'all');
    return { day, global: { used: globalUsed, limit: cfg.global }, ...storage.usage.summary(day) };
  }

  function prune() {
    const t = now();
    return storage.usage.prune({
      countersBeforeDay: dayKey(t - COUNTER_RETENTION_DAYS * DAY_MS),
      ledgerBeforeTs: t - LEDGER_RETENTION_DAYS * DAY_MS,
    });
  }

  const describeLimits = () => `global ${cfg.global}/hari, user public ${cfg.publicUser}, server public ${cfg.publicGuild}, `
    + `anggota server utama ${cfg.homeUser}, server authorized ${cfg.authorizedGuild} (reset 00:00 UTC)`;

  return { reserve, settle, today, prune, describeLimits, limits: cfg, dayKey };
}

module.exports = { createUsage, dayKey };
