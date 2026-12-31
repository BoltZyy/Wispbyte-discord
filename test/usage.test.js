'use strict';
/* Tahap C: kuota harian atomik, buku besar, reset UTC, fail-closed, Trusted. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initStorage } = require('../src/storage');
const { createUsage } = require('../src/ai/usage');
const { createTrusted } = require('../src/ai/trusted');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy } = require('../src/ai/policy');

const silent = { log() {}, warn() {}, error() {} };
const OG = 'HOME';
const OWNER = 'OWNER1';
const T0 = Date.UTC(2026, 11, 30, 12, 0, 0); // 2026-12-30 12:00 UTC

function setup(env = {}, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-us-'))) {
  const dbPath = path.join(dir, 'u.sqlite');
  const storage = initStorage({ dbPath, log: silent });
  let t = T0;
  const usage = createUsage({ storage, ownerGuildId: OG, env, now: () => t, log: silent });
  return { dir, dbPath, storage, usage, setNow: (x) => { t = x; }, tick: (ms) => { t += ms; } };
}
const ctx = (over = {}) => ({ guildId: 'PUB', userId: 'U1', entry: 'prefix', guildTier: 'public', userTier: 'member', ...over });

test('user public: 3 per hari; yang ditolak TIDAK memakai kuota; pengguna lain tidak terpengaruh', () => {
  const s = setup();
  for (let k = 0; k < 3; k++) assert.equal(s.usage.reserve(ctx()).ok, true);
  assert.deepEqual(s.usage.reserve(ctx()), { ok: false, reason: 'user' });
  assert.equal(s.storage.usage.count('2026-12-30', 'user', 'U1'), 3, 'penolakan tidak menambah hitungan');
  assert.equal(s.usage.reserve(ctx({ userId: 'U2' })).ok, true);
});

test('server public: 10 per hari lintas pengguna; alasan "guild"', () => {
  const s = setup();
  for (let k = 0; k < 10; k++) assert.equal(s.usage.reserve(ctx({ userId: `U${k}` })).ok, true);
  assert.deepEqual(s.usage.reserve(ctx({ userId: 'U99' })), { ok: false, reason: 'guild' });
});

test('anggota server utama: 40 per hari, tanpa kuota server, penghitung terpisah dari server lain', () => {
  const s = setup();
  for (let k = 0; k < 3; k++) s.usage.reserve(ctx()); // habiskan jatah public
  assert.equal(s.usage.reserve(ctx()).ok, false);
  const home = (u) => ctx({ guildId: OG, guildTier: 'owner', userId: u });
  for (let k = 0; k < 40; k++) assert.equal(s.usage.reserve(home('U1')).ok, true, `ke-${k + 1}`);
  assert.deepEqual(s.usage.reserve(home('U1')), { ok: false, reason: 'user' });
  assert.equal(s.usage.reserve(home('U2')).ok, true, 'tidak ada kuota server di server utama');
});

test('owner dan trusted: tanpa kuota user/server, tetapi tetap dihitung dan dibatasi global', () => {
  const s = setup({ GLOBAL_DAILY_REQUEST_LIMIT: '5' });
  for (let k = 0; k < 3; k++) assert.equal(s.usage.reserve(ctx({ userId: 'OWN', userTier: 'owner' })).ok, true);
  for (let k = 0; k < 2; k++) assert.equal(s.usage.reserve(ctx({ userId: 'TR', userTier: 'trusted' })).ok, true);
  assert.deepEqual(s.usage.reserve(ctx({ userId: 'OWN', userTier: 'owner' })), { ok: false, reason: 'global' });
  assert.deepEqual(s.usage.reserve(ctx({ userId: 'U9' })), { ok: false, reason: 'global' });
  assert.equal(s.storage.usage.count('2026-12-30', 'global', 'all'), 5);
});

test('default batas global 300; nilai env tidak valid/0 kembali ke default (tidak bisa dimatikan tak sengaja)', () => {
  assert.equal(setup().usage.limits.global, 300);
  assert.equal(setup({ GLOBAL_DAILY_REQUEST_LIMIT: '0' }).usage.limits.global, 300);
  assert.equal(setup({ GLOBAL_DAILY_REQUEST_LIMIT: 'abc' }).usage.limits.global, 300);
});

test('server authorized: batas bawaan 50, atau daily_limit milik server', () => {
  const s = setup({ AUTHORIZED_GUILD_DAILY_LIMIT: '2' });
  s.storage.guilds.setStatus('100000000000000002', 'authorized', { actorId: OWNER });
  s.storage.guilds.setDailyLimit('100000000000000002', 1, { actorId: OWNER });
  const a = (g, u) => ctx({ guildId: g, guildTier: 'authorized', userId: u });
  assert.equal(s.usage.reserve(a('AUTH1', 'U1')).ok, true);
  assert.equal(s.usage.reserve(a('AUTH1', 'U2')).ok, true);
  assert.equal(s.usage.reserve(a('AUTH1', 'U3')).reason, 'guild');
  assert.equal(s.usage.reserve(a('100000000000000002', 'U1')).ok, true);
  assert.equal(s.usage.reserve(a('100000000000000002', 'U2')).reason, 'guild');
});

test('settle: dibatalkan -> semua kuota kembali; sukses -> terpakai; gagal terkirim -> user/server kembali, global tetap', () => {
  const s = setup();
  const count = (scope, id) => s.storage.usage.count('2026-12-30', scope, id);
  const a = s.usage.reserve(ctx());
  s.usage.settle(a, { dispatched: false, reason: 'blocked' });
  assert.deepEqual([count('user', 'U1'), count('guild', 'PUB'), count('global', 'all')], [0, 0, 0]);
  assert.equal(s.storage.usage.getLedger(a.id).status, 'cancelled');

  const b = s.usage.reserve(ctx());
  s.usage.settle(b, { dispatched: true, success: true, provider: 'groq-1', model: 'm', attempts: 2, attemptLog: [{ provider: 'g', model: 'x', ok: false, status: 429 }, { provider: 'groq-1', model: 'm', ok: true }] });
  assert.deepEqual([count('user', 'U1'), count('guild', 'PUB'), count('global', 'all')], [1, 1, 1]);
  const row = s.storage.usage.getLedger(b.id);
  assert.equal(row.status, 'success');
  assert.equal(row.attempts, 2);
  assert.equal(row.attemptLog[0].status, 429);

  const c = s.usage.reserve(ctx());
  s.usage.settle(c, { dispatched: true, success: false, attempts: 3, reason: 'all_failed' });
  assert.deepEqual([count('user', 'U1'), count('guild', 'PUB'), count('global', 'all')], [1, 1, 2], 'global tetap karena provider sudah dipanggil');
  assert.equal(s.storage.usage.getLedger(c.id).status, 'failed');
});

test('settle idempoten: pengembalian tidak terjadi dua kali', () => {
  const s = setup();
  const a = s.usage.reserve(ctx());
  s.usage.settle(a, { dispatched: false });
  s.usage.settle(a, { dispatched: false });
  assert.equal(s.storage.usage.count('2026-12-30', 'global', 'all'), 0);
  assert.equal(s.storage.usage.count('2026-12-30', 'user', 'U1'), 0);
});

test('atomik: dua koneksi ke file yang sama berebut slot terakhir -> hanya satu yang menang', () => {
  const a = setup({ PUBLIC_USER_DAILY_LIMIT: '1' });
  const second = initStorage({ dbPath: a.dbPath, log: silent });
  const usage2 = createUsage({ storage: second, ownerGuildId: OG, env: { PUBLIC_USER_DAILY_LIMIT: '1' }, now: () => T0, log: silent });
  const results = [a.usage.reserve(ctx()), usage2.reserve(ctx())];
  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  assert.equal(a.storage.usage.count('2026-12-30', 'user', 'U1'), 1);
});

test('batas hari UTC: 23:59:59 masih hari lama, 00:00:00 hari baru dengan kuota segar', () => {
  const s = setup({ PUBLIC_USER_DAILY_LIMIT: '1' });
  s.setNow(Date.UTC(2026, 11, 30, 23, 59, 59));
  assert.equal(s.usage.reserve(ctx()).ok, true);
  assert.equal(s.usage.reserve(ctx()).reason, 'user');
  s.setNow(Date.UTC(2026, 11, 31, 0, 0, 0));
  assert.equal(s.usage.reserve(ctx()).ok, true);
  assert.equal(s.storage.usage.count('2026-12-30', 'user', 'U1'), 1);
  assert.equal(s.storage.usage.count('2026-12-31', 'user', 'U1'), 1);
});

test('restart: kuota tetap tersimpan setelah database dibuka ulang', () => {
  const s = setup({ PUBLIC_USER_DAILY_LIMIT: '2' });
  s.usage.reserve(ctx()); s.usage.reserve(ctx());
  s.storage.close();
  const storage = initStorage({ dbPath: s.dbPath, log: silent });
  const usage = createUsage({ storage, ownerGuildId: OG, env: { PUBLIC_USER_DAILY_LIMIT: '2' }, now: () => T0, log: silent });
  assert.equal(usage.reserve(ctx()).reason, 'user');
});

test('fail-closed: tanpa database atau database tertutup -> ditolak dengan alasan db', () => {
  assert.deepEqual(createUsage({ storage: null, log: silent }).reserve(ctx()), { ok: false, reason: 'db' });
  const s = setup();
  s.storage.close();
  assert.deepEqual(s.usage.reserve(ctx()), { ok: false, reason: 'db' });
});

test('buku besar: tidak menyimpan isi pesan; today() dan prune() bekerja', () => {
  const s = setup();
  const a = s.usage.reserve(ctx({ entry: 'mention' }));
  s.usage.settle(a, { dispatched: true, success: true, provider: 'groq-1', model: 'm', attempts: 1 });
  const row = s.storage.usage.getLedger(a.id);
  assert.deepEqual(Object.keys(row).sort(), ['attemptLog', 'attempts', 'chargedGuild', 'chargedUser', 'createdAt', 'day', 'entry', 'finishedAt', 'guildId', 'guildTier', 'id', 'inputTokens', 'latencyMs', 'model', 'outputTokens', 'provider', 'reason', 'status', 'userId', 'userScope', 'userTier']);
  const today = s.usage.today();
  assert.equal(today.global.used, 1);
  assert.equal(today.byStatus.success, 1);
  s.setNow(T0 + 100 * 24 * 60 * 60 * 1000);
  const pruned = s.usage.prune();
  assert.equal(pruned.ledger, 1);
  assert.equal(pruned.counters, 3);
});

test('trusted: tambah/cabut tercatat di audit; has() gagal-ketat; policy memberi tier dan RPM trusted', () => {
  const s = setup();
  const trusted = createTrusted({ storage: s.storage });
  assert.deepEqual(trusted.add('T1', { actorId: 'OWN' }), { changed: true });
  assert.deepEqual(trusted.add('T1', { actorId: 'OWN' }), { changed: false });
  assert.equal(trusted.has('T1'), true);
  const killSwitch = createKillSwitch({ storage: s.storage });
  const policy = createPolicy({ storage: s.storage, killSwitch, trusted, ownerGuildId: OG, env: { TRUSTED_USER_RPM: '3', PUBLIC_USER_RPM: '1' }, now: () => T0 });
  assert.equal(policy.evaluate({ guildId: OG, userId: 'T1' }).userTier, 'trusted');
  assert.equal(policy.evaluate({ guildId: OG, userId: 'X' }).userTier, 'member');
  assert.equal(policy.evaluate({ guildId: OG, userId: 'OWN', isOwner: true }).userTier, 'owner');
  assert.deepEqual(trusted.remove('T1', { actorId: 'OWN' }), { changed: true });
  assert.equal(trusted.has('T1'), false);
  assert.deepEqual(s.storage.audit.list({ guildId: '_system' }).map((r) => r.action).filter((a) => a.startsWith('trusted')).sort(), ['trusted_add', 'trusted_remove']);
  s.storage.close();
  assert.equal(trusted.has('T1'), false);
  assert.equal(createTrusted({ storage: null }).has('T1'), false);
});
