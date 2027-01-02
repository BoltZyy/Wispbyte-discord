'use strict';

/**
 * Repository pemakaian AI: penghitung kuota harian + buku besar. Hanya primitif;
 * aturan kuota ada di src/ai/usage.js dan SELALU dipanggil di dalam db.transaction.
 * Semua fungsi melempar error kalau gagal (pemanggil harus gagal-tertutup).
 */
const SCOPES = new Set(['user', 'user_home', 'guild', 'global']);
const STATUSES = new Set(['success', 'failed', 'cancelled']);

function createUsageRepo(db) {
  const selectCount = db.prepare('SELECT used FROM usage_daily WHERE day = ? AND scope = ? AND id = ?');
  const upsert = db.prepare(`
    INSERT INTO usage_daily (day, scope, id, used) VALUES (?, ?, ?, MAX(0, ?))
    ON CONFLICT (day, scope, id) DO UPDATE SET used = MAX(0, used + ?)`);
  const insertLedger = db.prepare(`
    INSERT INTO usage_ledger (day, created_at, guild_id, user_id, entry, guild_tier, user_tier, user_scope, charged_user, charged_guild, weight, image_count, category)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const selectLedger = db.prepare('SELECT * FROM usage_ledger WHERE id = ?');
  const updateLedger = db.prepare(`
    UPDATE usage_ledger SET status = ?, finished_at = ?, provider = ?, model = ?, attempts = ?, attempt_log = ?,
      latency_ms = ?, input_tokens = ?, output_tokens = ?, reason = ?, image_bytes = COALESCE(?, image_bytes)
    WHERE id = ? AND status = 'reserved'`);

  const checkScope = (scope) => { if (!SCOPES.has(scope)) throw new TypeError(`scope tidak valid: ${scope}`); return scope; };

  return {
    count(day, scope, id) {
      const row = selectCount.get(String(day), checkScope(scope), String(id));
      return row ? row.used : 0;
    },
    /** delta bisa negatif (pengembalian); nilai tidak pernah di bawah 0. */
    add(day, scope, id, delta) {
      const d = Number(delta);
      if (!Number.isInteger(d)) throw new TypeError('delta harus bilangan bulat');
      upsert.run(String(day), checkScope(scope), String(id), d, d);
    },
    openLedger({ day, createdAt, guildId, userId, entry, guildTier, userTier, userScope = null, chargedUser = false, chargedGuild = false, weight = 1, imageCount = 0, category = null }) {
      const res = insertLedger.run(String(day), createdAt, String(guildId), String(userId), String(entry), String(guildTier),
        String(userTier), userScope, chargedUser ? 1 : 0, chargedGuild ? 1 : 0, weight, imageCount, category);
      return Number(res.lastInsertRowid);
    },
    getLedger(id) {
      const r = selectLedger.get(Number(id));
      if (!r) return null;
      return {
        id: r.id, day: r.day, createdAt: r.created_at, finishedAt: r.finished_at, guildId: r.guild_id, userId: r.user_id,
        entry: r.entry, guildTier: r.guild_tier, userTier: r.user_tier, status: r.status, userScope: r.user_scope,
        chargedUser: r.charged_user === 1, chargedGuild: r.charged_guild === 1, provider: r.provider, model: r.model,
        attempts: r.attempts, attemptLog: r.attempt_log === null ? null : JSON.parse(r.attempt_log), latencyMs: r.latency_ms,
        inputTokens: r.input_tokens, outputTokens: r.output_tokens, reason: r.reason,
        weight: r.weight, imageCount: r.image_count, imageBytes: r.image_bytes, category: r.category,
      };
    },
    /** Hanya mengubah baris yang masih 'reserved'. Mengembalikan true bila baris berubah. */
    finishLedger(id, { status, finishedAt, provider = null, model = null, attempts = 0, attemptLog = null, latencyMs = null, inputTokens = null, outputTokens = null, reason = null, imageBytes = null }) {
      if (!STATUSES.has(status)) throw new TypeError(`status tidak valid: ${status}`);
      const res = updateLedger.run(status, finishedAt, provider, model, attempts, attemptLog === null ? null : JSON.stringify(attemptLog),
        latencyMs, inputTokens, outputTokens, reason, imageBytes, Number(id));
      return res.changes > 0;
    },
    /** Ringkasan satu hari untuk /system usage. */
    summary(day) {
      const d = String(day);
      const byStatus = {};
      for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM usage_ledger WHERE day = ? GROUP BY status').all(d)) byStatus[r.status] = r.n;
      const byGuild = db.prepare(`SELECT guild_id AS guildId, COUNT(*) AS n FROM usage_ledger
        WHERE day = ? AND status IN ('reserved', 'success', 'failed') GROUP BY guild_id ORDER BY n DESC LIMIT 5`).all(d);
      const attempts = db.prepare('SELECT COALESCE(SUM(attempts), 0) AS n FROM usage_ledger WHERE day = ?').get(d).n;
      const img = db.prepare(`SELECT COALESCE(SUM(CASE WHEN image_count > 0 THEN 1 ELSE 0 END), 0) AS n, COALESCE(SUM(image_bytes), 0) AS bytes
        FROM usage_ledger WHERE day = ? AND status IN ('reserved', 'success', 'failed')`).get(d);
      const byCategory = {};
      for (const r of db.prepare(`SELECT COALESCE(category, 'n/a') AS c, COUNT(*) AS n FROM usage_ledger
        WHERE day = ? AND status IN ('reserved', 'success', 'failed') GROUP BY c`).all(d)) byCategory[r.c] = r.n;
      return { byStatus, byGuild, attempts, byCategory, images: { requests: img.n, bytes: img.bytes } };
    },
    /** Menghapus buku besar dan penghitung per-pengguna (bukan penghitung server/global). */
    deleteUser(userId) {
      const id = String(userId);
      const l = db.prepare('DELETE FROM usage_ledger WHERE user_id = ?').run(id).changes;
      const c = db.prepare("DELETE FROM usage_daily WHERE scope IN ('user', 'user_home') AND id = ?").run(id).changes;
      return { ledger: l, counters: c };
    },
    prune({ countersBeforeDay, ledgerBeforeTs }) {
      const a = db.prepare('DELETE FROM usage_daily WHERE day < ?').run(String(countersBeforeDay)).changes;
      const b = db.prepare('DELETE FROM usage_ledger WHERE created_at < ?').run(Number(ledgerBeforeTs)).changes;
      return { counters: a, ledger: b };
    },
  };
}

module.exports = { createUsageRepo };
