'use strict';

/**
 * Migrasi skema SQLite. Versi disimpan di PRAGMA user_version.
 * ATURAN: jangan pernah mengubah migrasi yang sudah dirilis — tambahkan migrasi
 * baru dengan nomor berikutnya. Waktu disimpan sebagai epoch milidetik.
 * ID Discord disimpan sebagai TEXT (snowflake melebihi batas aman angka JS).
 */
const MIGRATIONS = [
  {
    version: 1,
    name: 'guild_settings + moderation_logs',
    sql: `
      CREATE TABLE guild_settings (
        guild_id   TEXT    NOT NULL,
        key        TEXT    NOT NULL,
        value      TEXT    NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, key)
      ) STRICT;

      -- Satu tabel log = audit trail seluruh fitur moderasi.
      -- JANGAN menyimpan jawaban rahasia verification di kolom details.
      CREATE TABLE moderation_logs (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id   TEXT    NOT NULL,
        action     TEXT    NOT NULL,
        actor_id   TEXT,
        target_id  TEXT,
        reason     TEXT,
        status     TEXT    NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failed', 'partial')),
        details    TEXT,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX idx_modlogs_guild_time ON moderation_logs (guild_id, created_at DESC);
      CREATE INDEX idx_modlogs_target     ON moderation_logs (guild_id, target_id, created_at DESC);
    `,
  },
  {
    version: 2,
    name: 'warnings',
    sql: `
      -- status 'expired' disiapkan sekarang agar tidak perlu membangun ulang tabel
      -- (SQLite tidak bisa mengubah CHECK); logika kedaluwarsa belum diimplementasikan.
      CREATE TABLE warnings (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id       TEXT    NOT NULL,
        user_id        TEXT    NOT NULL,
        moderator_id   TEXT    NOT NULL,
        reason         TEXT    NOT NULL,
        created_at     INTEGER NOT NULL,
        status         TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed', 'expired')),
        removed_by     TEXT,
        removed_at     INTEGER,
        removed_reason TEXT
      ) STRICT;
      CREATE INDEX idx_warnings_user ON warnings (guild_id, user_id, status, created_at DESC);
    `,
  },
  {
    version: 3,
    name: 'verification_records',
    sql: `
      -- Status 'pending_approval', 'approved', 'rejected' dicadangkan untuk verification
      -- softban (persetujuan staf); belum dipakai. Disiapkan sekarang agar tidak perlu
      -- membangun ulang tabel (SQLite tidak bisa mengubah CHECK).
      -- JANGAN menyimpan jawaban peserta di tabel ini.
      CREATE TABLE verification_records (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id    TEXT    NOT NULL,
        user_id     TEXT    NOT NULL,
        status      TEXT    NOT NULL DEFAULT 'started'
                    CHECK (status IN ('started', 'passed', 'failed_attempts', 'timeout', 'pending_approval', 'approved', 'rejected')),
        attempts    INTEGER NOT NULL DEFAULT 0,
        started_at  INTEGER NOT NULL,
        finished_at INTEGER
      ) STRICT;
      CREATE INDEX idx_verif_user ON verification_records (guild_id, user_id, started_at DESC);
    `,
  },
  {
    version: 4,
    name: 'banned_word_rules',
    sql: `
      -- mode 'regex' dicadangkan (belum didukung; SQLite tidak bisa mengubah CHECK).
      -- allow_pass = aturan ini menawarkan challenge dan pass (tahap 5); pass_days = masa berlaku pass.
      -- Daftar pengecualian disimpan sebagai array JSON berisi ID role/channel.
      CREATE TABLE banned_word_rules (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id        TEXT    NOT NULL,
        name            TEXT    NOT NULL,
        phrase          TEXT    NOT NULL,
        mode            TEXT    NOT NULL CHECK (mode IN ('exact', 'evasion', 'regex')),
        reason          TEXT    NOT NULL,
        enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        allow_pass      INTEGER NOT NULL DEFAULT 0 CHECK (allow_pass IN (0, 1)),
        pass_days       INTEGER NOT NULL DEFAULT 30 CHECK (pass_days BETWEEN 1 AND 365),
        exempt_roles    TEXT    NOT NULL DEFAULT '[]',
        exempt_channels TEXT    NOT NULL DEFAULT '[]',
        created_by      TEXT    NOT NULL,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX idx_rules_guild ON banned_word_rules (guild_id, enabled);
    `,
  },
  {
    version: 5,
    name: 'moderation_passes',
    sql: `
      -- Pass = pengecualian untuk SATU aturan (guild + pengguna + aturan), selalu punya masa berlaku.
      -- SQLite adalah sumber kebenaran: status dibaca langsung dari sini (tanpa cache) sehingga
      -- pencabutan berlaku seketika. Menghapus aturan ikut menghapus pass-nya (ON DELETE CASCADE).
      CREATE TABLE moderation_passes (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id       TEXT    NOT NULL,
        user_id        TEXT    NOT NULL,
        rule_id        INTEGER NOT NULL REFERENCES banned_word_rules (id) ON DELETE CASCADE,
        source         TEXT    NOT NULL DEFAULT 'challenge' CHECK (source IN ('challenge', 'manual')),
        status         TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
        granted_at     INTEGER NOT NULL,
        expires_at     INTEGER NOT NULL,
        revoked_by     TEXT,
        revoked_at     INTEGER,
        revoked_reason TEXT
      ) STRICT;
      CREATE UNIQUE INDEX uq_pass_active ON moderation_passes (guild_id, user_id, rule_id) WHERE status = 'active';
      CREATE INDEX idx_pass_guild ON moderation_passes (guild_id, status, expires_at);
    `,
  },
  {
    version: 6,
    name: 'verify_softbans',
    sql: `
      -- Kasus softban-verifikasi: anggota kehilangan role Verified, harus verifikasi ulang, lalu MENUNGGU
      -- persetujuan staf. Status 'awaiting_verification', 'pending_approval', dan 'rejected' bersifat
      -- MEMBLOKIR: selama salah satunya ada, jalur verifikasi biasa tidak boleh memberi role Verified.
      -- Hanya satu kasus memblokir per anggota (indeks unik parsial).
      CREATE TABLE verify_softbans (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id         TEXT    NOT NULL,
        user_id          TEXT    NOT NULL,
        moderator_id     TEXT    NOT NULL,
        reason           TEXT,
        status           TEXT    NOT NULL DEFAULT 'awaiting_verification'
                         CHECK (status IN ('awaiting_verification', 'pending_approval', 'approved', 'rejected', 'cancelled')),
        created_at       INTEGER NOT NULL,
        verified_at      INTEGER,
        decided_by       TEXT,
        decided_at       INTEGER,
        decision_note    TEXT,
        role_restored_at INTEGER
      ) STRICT;
      CREATE UNIQUE INDEX uq_softban_blocking ON verify_softbans (guild_id, user_id)
        WHERE status IN ('awaiting_verification', 'pending_approval', 'rejected');
      CREATE INDEX idx_softban_guild ON verify_softbans (guild_id, status);
    `,
  },
  {
    version: 7,
    name: 'usage_quota',
    sql: `
      -- Penghitung kuota per hari (hari UTC, format YYYY-MM-DD). scope: user (server publik/authorized),
      -- user_home (anggota server utama), guild, global. Direservasi atomik di dalam transaksi.
      CREATE TABLE usage_daily (
        day   TEXT    NOT NULL,
        scope TEXT    NOT NULL CHECK (scope IN ('user', 'user_home', 'guild', 'global')),
        id    TEXT    NOT NULL,
        used  INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
        PRIMARY KEY (day, scope, id)
      ) STRICT;
      -- Buku besar pemakaian: satu baris per permintaan AI. TIDAK menyimpan isi pesan, jawaban, gambar,
      -- maupun API key. Token diisi bila provider melaporkannya (saat ini umumnya NULL).
      CREATE TABLE usage_ledger (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        day            TEXT    NOT NULL,
        created_at     INTEGER NOT NULL,
        finished_at    INTEGER,
        guild_id       TEXT    NOT NULL,
        user_id        TEXT    NOT NULL,
        entry          TEXT    NOT NULL,
        guild_tier     TEXT    NOT NULL,
        user_tier      TEXT    NOT NULL,
        status         TEXT    NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'success', 'failed', 'cancelled')),
        user_scope     TEXT,
        charged_user   INTEGER NOT NULL DEFAULT 0,
        charged_guild  INTEGER NOT NULL DEFAULT 0,
        provider       TEXT,
        model          TEXT,
        attempts       INTEGER NOT NULL DEFAULT 0,
        attempt_log    TEXT,
        latency_ms     INTEGER,
        input_tokens   INTEGER,
        output_tokens  INTEGER,
        reason         TEXT
      ) STRICT;
      CREATE INDEX idx_ledger_day ON usage_ledger (day, status);
      CREATE INDEX idx_ledger_guild_day ON usage_ledger (guild_id, day);
    `,
  },
  {
    version: 8,
    name: 'guilds',
    sql: `
      -- Catatan otorisasi server. Server utama (OWNER_GUILD_ID) TIDAK disimpan di sini: tier-nya dari env.
      -- Tanpa baris = public. status 'disabled' = AI mati di server itu (termasuk Trusted).
      CREATE TABLE guilds (
        guild_id    TEXT    PRIMARY KEY CHECK (length(guild_id) BETWEEN 17 AND 20),
        status      TEXT    NOT NULL CHECK (status IN ('authorized', 'public', 'disabled')),
        daily_limit INTEGER CHECK (daily_limit IS NULL OR daily_limit > 0),
        note        TEXT,
        updated_by  TEXT,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX idx_guilds_status ON guilds (status);
    `,
  },
  {
    version: 9,
    name: 'usage_vision',
    sql: `
      -- Aditif: bobot kuota (permintaan bergambar = 2 slot) dan ukuran gambar. Isi gambar TIDAK disimpan.
      ALTER TABLE usage_ledger ADD COLUMN weight INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE usage_ledger ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE usage_ledger ADD COLUMN image_bytes INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    name: 'usage_category',
    sql: `
      -- Aditif: kategori routing lokal (simple/general/complex/coding/vision). Isi pesan TIDAK disimpan.
      ALTER TABLE usage_ledger ADD COLUMN category TEXT;
    `,
  },
  {
    version: 11,
    name: 'consents',
    sql: `
      -- Persetujuan ketentuan untuk fitur AI. Satu baris per pengguna. Hanya ID dan metadata persetujuan.
      -- withdrawn_at terisi saat ditarik; baris dihapus penuh saat pengguna menghapus datanya.
      CREATE TABLE consents (
        user_id          TEXT    PRIMARY KEY,
        terms_version    TEXT    NOT NULL,
        privacy_version  TEXT    NOT NULL,
        age_18_confirmed INTEGER NOT NULL CHECK (age_18_confirmed IN (0, 1)),
        accepted_at      INTEGER NOT NULL,
        withdrawn_at     INTEGER
      ) STRICT;
    `,
  },
];

module.exports = { MIGRATIONS };
