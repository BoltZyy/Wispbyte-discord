'use strict';

/**
 * Catatan otorisasi server (tabel guilds). Semua fungsi melempar error kalau gagal.
 * Pemanggil TIDAK boleh menganggap server sudah diotorisasi kalau penulisan gagal.
 */
const STATUSES = Object.freeze(['authorized', 'public', 'disabled']);
const SNOWFLAKE = /^\d{17,20}$/;

function assertGuildId(value) {
  const s = String(value ?? '').trim();
  if (!SNOWFLAKE.test(s)) throw new TypeError('ID server tidak valid (harus angka 17–20 digit).');
  return s;
}

function mapRow(r) {
  return {
    guildId: r.guild_id, status: r.status, dailyLimit: r.daily_limit ?? null, note: r.note ?? null,
    updatedBy: r.updated_by ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function createGuildsRepo(db, { now = Date.now } = {}) {
  const select = db.prepare('SELECT * FROM guilds WHERE guild_id = ?');
  const upsertStatus = db.prepare(`
    INSERT INTO guilds (guild_id, status, note, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (guild_id) DO UPDATE SET status = excluded.status, note = excluded.note,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at`);
  const upsertLimit = db.prepare(`
    INSERT INTO guilds (guild_id, status, daily_limit, updated_by, created_at, updated_at) VALUES (?, 'authorized', ?, ?, ?, ?)
    ON CONFLICT (guild_id) DO UPDATE SET daily_limit = excluded.daily_limit, updated_by = excluded.updated_by,
      updated_at = excluded.updated_at`);
  const list = db.prepare('SELECT * FROM guilds ORDER BY updated_at DESC LIMIT ?');

  return {
    STATUSES,
    assertGuildId,
    /** Pencarian tidak melempar: ID yang bukan format snowflake pasti tidak punya catatan. */
    get(guildId) {
      const s = String(guildId ?? '');
      if (!SNOWFLAKE.test(s)) return null;
      const row = select.get(s);
      return row ? mapRow(row) : null;
    },
    /** Mengubah status; daily_limit tetap. Mengembalikan catatan baru. */
    setStatus(guildId, status, { actorId = null, note = null } = {}) {
      const id = assertGuildId(guildId);
      if (!STATUSES.includes(status)) throw new TypeError(`status tidak valid: ${status}`);
      const t = now();
      upsertStatus.run(id, status, note === null ? null : String(note).slice(0, 200), actorId === null ? null : String(actorId), t, t);
      return mapRow(select.get(id));
    },
    /** null = pakai default. Hanya untuk server authorized (dicek pemanggil). */
    setDailyLimit(guildId, limit, { actorId = null } = {}) {
      const id = assertGuildId(guildId);
      if (limit !== null && !(Number.isInteger(limit) && limit > 0)) throw new TypeError('daily_limit harus bilangan bulat > 0 atau null');
      const t = now();
      upsertLimit.run(id, limit, actorId === null ? null : String(actorId), t, t);
      return mapRow(select.get(id));
    },
    list({ limit = 25 } = {}) {
      return list.all(Math.max(1, Math.min(100, Number(limit) || 25))).map(mapRow);
    },
  };
}

module.exports = { createGuildsRepo, assertGuildId };
