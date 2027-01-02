'use strict';

/* =========================================================================
 * KUOTA & PEMAKAIAN AI. Hari = hari UTC (reset 00:00 UTC = 07:00 WIB).
 *  - Pengguna Owner/Trusted: tanpa kuota harian user/server, tetap kena batas global.
 *  - Anggota server utama (OWNER_GUILD_ID): kuota user terpisah (default 40/hari), tanpa kuota server.
 *  - Server public: user 3/hari, server 10/hari. Server authorized: user 3/hari, server 50/hari (atau daily_limit di tabel guilds).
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
    attempts: intFromEnv(env.GLOBAL_DAILY_ATTEMPT_LIMIT, 1000),
  });

  function limitsFor({ guildId, guildTier, userTier }) {
    if (userTier === 'owner' || userTier === 'trusted') return { user: null, guild: null, userScope: null };
    const home = guildTier === 'owner';
    let guild = null;
    if (!home) {
      if (guildTier === 'authorized') {
        const custom = storage.guilds.get(guildId)?.dailyLimit ?? null;
        guild = custom !== null ? custom : cfg.authorizedGuild;
      } else {
        guild = cfg.publicGuild;
      }
    }
    return { user: home ? cfg.homeUser : cfg.publicUser, userScope: home ? 'user_home' : 'user', guild };
  }

  /** Memesan satu slot. Mengembalikan { ok: true, ...reservation } atau { ok: false, reason: 'user'|'guild'|'global'|'db' }. */
  /** weight = jumlah slot yang dipakai (permintaan bergambar = 2). Cek: terpakai + weight <= batas. */
  function reserve({ guildId, userId, entry, guildTier, userTier, weight = 1, imageCount = 0, category = null }) {
    try {
      return storage.db.transaction(() => {
        const t = now();
        const day = dayKey(t);
        const lim = limitsFor({ guildId, guildTier, userTier });
        const repo = storage.usage;
        if (lim.user !== null && repo.count(day, lim.userScope, userId) + weight > lim.user) return { ok: false, reason: 'user', weight };
        if (lim.guild !== null && repo.count(day, 'guild', guildId) + weight > lim.guild) return { ok: false, reason: 'guild', weight };
        if (repo.count(day, 'global', 'all') + weight > cfg.global) return { ok: false, reason: 'global', weight };
        repo.add(day, 'global', 'all', weight);
        if (lim.user !== null) repo.add(day, lim.userScope, userId, weight);
        if (lim.guild !== null) repo.add(day, 'guild', guildId, weight);
        const id = repo.openLedger({
          day, createdAt: t, guildId, userId, entry, guildTier, userTier,
          userScope: lim.userScope, chargedUser: lim.user !== null, chargedGuild: lim.guild !== null, weight, imageCount, category,
        });
        return {
          ok: true, id, day, startedAt: t, guildId, userId, userScope: lim.userScope, weight,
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
  function settle(res, { dispatched = false, success = false, provider = null, model = null, attempts = 0, attemptLog = null, reason = null, imageBytes = null } = {}) {
    try {
      storage.db.transaction(() => {
        const repo = storage.usage;
        const ledger = repo.getLedger(res.id);
        if (!ledger || ledger.status !== 'reserved') return;
        const status = !dispatched ? 'cancelled' : success ? 'success' : 'failed';
        const refundUserGuild = status !== 'success';
        const refundGlobal = status === 'cancelled';
        const w = res.weight || 1;
        if (refundGlobal) repo.add(res.day, 'global', 'all', -w);
        if (refundUserGuild && res.chargedUser) repo.add(res.day, res.userScope, res.userId, -w);
        if (refundUserGuild && res.chargedGuild) repo.add(res.day, 'guild', res.guildId, -w);
        const t = now();
        repo.finishLedger(res.id, {
          status, finishedAt: t, provider, model, attempts, attemptLog, latencyMs: t - res.startedAt, reason, imageBytes,
        });
      });
      return true;
    } catch (err) {
      log.error(`[Usage] Gagal menyelesaikan reservasi #${res.id}: ${err.message} (kuota tetap terpakai)`);
      return false;
    }
  }

  /**
   * Mengambil satu slot percobaan provider dari anggaran harian global (fallback ikut terhitung).
   * Dipanggil TEPAT sebelum provider dipanggil. false = anggaran habis, provider tidak dipanggil.
   * Disimpan di usage_daily dengan scope 'global' dan id 'attempts' (tanpa perubahan skema).
   */
  function takeAttempt() {
    try {
      return storage.db.transaction(() => {
        const day = dayKey(now());
        if (storage.usage.count(day, 'global', 'attempts') >= cfg.attempts) return false;
        storage.usage.add(day, 'global', 'attempts', 1);
        return true;
      });
    } catch (err) {
      log.error(`[Usage] Gagal mencatat percobaan (ditolak, fail-closed): ${err.message}`);
      return false;
    }
  }

  /** Anggaran harian panggilan Decisions (hanya yang benar-benar dikirim ke Google). */
  function takeDecision(limit) {
    try {
      return storage.db.transaction(() => {
        const day = dayKey(now());
        if (storage.usage.count(day, 'global', 'decisions') >= limit) return false;
        storage.usage.add(day, 'global', 'decisions', 1);
        return true;
      });
    } catch (err) {
      log.error(`[Usage] Gagal mencatat panggilan Decisions: ${err.message}`);
      return false;
    }
  }

  /** Penghitung evaluasi shadow (agree/differ/fallback). Gagal diam-diam: evaluasi tidak boleh memengaruhi jawaban. */
  function bump(id) {
    try {
      storage.db.transaction(() => storage.usage.add(dayKey(now()), 'global', `dec_${id}`, 1));
    } catch { /* abaikan */ }
  }

  function today() {
    const t = now();
    const day = dayKey(t);
    const globalUsed = storage.usage.count(day, 'global', 'all');
    const attemptsUsed = storage.usage.count(day, 'global', 'attempts');
    const c = (id) => storage.usage.count(day, 'global', id);
    const decisions = { calls: c('decisions'), agree: c('dec_agree'), differ: c('dec_differ'), fallback: c('dec_fallback') };
    return { day, global: { used: globalUsed, limit: cfg.global }, attemptBudget: { used: attemptsUsed, limit: cfg.attempts }, decisions, ...storage.usage.summary(day) };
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

  return { reserve, settle, takeAttempt, takeDecision, bump, today, prune, describeLimits, limits: cfg, dayKey };
}

module.exports = { createUsage, dayKey };
