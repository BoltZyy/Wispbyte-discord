'use strict';
/* Alur pesan end-to-end (tanpa Discord asli): kuota dipesan sebelum provider, ditolak = provider tidak dipanggil. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');
const { createTrusted } = require('../src/ai/trusted');
const { createQuotaNotifier } = require('../src/discord/quotaNotice');
const { registerMessageHandler } = require('../src/discord/messages');

const silent = { log() {}, warn() {}, error() {} };
const OG = 'HOME';
const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);

function world(env = {}, providerImpl = () => 'jawaban AI') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-qf-'));
  const storage = initStorage({ dbPath: path.join(dir, 'q.sqlite'), log: silent });
  let t = T0;
  const killSwitch = createKillSwitch({ storage });
  const trusted = createTrusted({ storage });
  const e = { PUBLIC_USER_RPM: '100', TRUSTED_USER_RPM: '100', OWNER_USER_RPM: '100', ...env };
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch, trusted, ownerGuildId: OG, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: OG, env: e, now: () => t, log: silent });
  const provider = { id: 'groq-1', type: 'groq', calls: 0 };
  provider.generateReply = async () => { provider.calls++; return providerImpl(provider.calls); };
  const handlers = [];
  const client = { user: { id: 'BOT' }, on: (_ev, fn) => handlers.push(fn) };
  const notifier = createQuotaNotifier({ repoUrl: 'https://github.com/example/ovelia', now: () => t });
  registerMessageHandler(client, [provider], { prefix: '!tanya', systemPrompt: 'x', wordFilter: null, policy, usage, quotaNotifier: notifier });
  const send = async ({ guildId = 'PUB', userId = 'U1', dmOk = true } = {}) => {
    const out = { replies: [], dms: [], reactions: [] };
    await handlers[0]({
      author: { id: userId, bot: false, send: async (m) => { if (!dmOk) throw new Error('DM tertutup'); out.dms.push(m); } },
      content: '!tanya halo', guildId, mentions: { has: () => false },
      channel: { id: `C-${guildId}`, sendTyping: async () => {} },
      reply: async (m) => { out.replies.push(m); },
      react: async (r) => { out.reactions.push(r); },
    });
    return out;
  };
  return { storage, provider, send, trusted, tick: (ms) => { t += ms; } };
}

test('user public: 3 dijawab, ke-4 ditolak SEBELUM provider, DM berisi saran fork dan waktu reset', async () => {
  const w = world();
  for (let k = 0; k < 3; k++) assert.deepEqual((await w.send()).replies, ['jawaban AI']);
  assert.equal(w.provider.calls, 3);
  const blocked = await w.send();
  assert.equal(w.provider.calls, 3, 'provider tidak dipanggil saat kuota habis');
  assert.deepEqual(blocked.replies, []);
  assert.match(blocked.dms[0], /Batas AI harian tercapai/);
  assert.match(blocked.dms[0], /fork/);
  assert.match(blocked.dms[0], /https:\/\/github\.com\/example\/ovelia/);
  assert.match(blocked.dms[0], /00:00 UTC \(07:00 WIB\)/);
});

test('DM tertutup -> balasan publik singkat tanpa detail pemakaian; berikutnya cukup reaksi (anti-spam)', async () => {
  const w = world({ PUBLIC_USER_DAILY_LIMIT: '1' });
  await w.send();
  const first = await w.send({ dmOk: false });
  assert.equal(first.replies.length, 1);
  assert.match(first.replies[0], /Batas AI harian tercapai/);
  assert.doesNotMatch(first.replies[0], /fork|\d+\/\d+/);
  const second = await w.send({ dmOk: false });
  assert.deepEqual(second.replies, []);
  assert.deepEqual(second.reactions, ['⚠️']);
  w.tick(10 * 60 * 1000 + 1);
  assert.equal((await w.send({ dmOk: false })).replies.length, 1, 'setelah cooldown, diberi tahu lagi');
});

test('kuota server: public 10/hari lintas pengguna; pesan khusus server', async () => {
  const w = world({ PUBLIC_USER_DAILY_LIMIT: '99' });
  for (let k = 0; k < 10; k++) assert.deepEqual((await w.send({ userId: `U${k}` })).replies, ['jawaban AI']);
  const blocked = await w.send({ userId: 'U50' });
  assert.match(blocked.dms[0], /server ini/);
  assert.equal(w.provider.calls, 10);
});

test('semua provider gagal: pengguna dapat pesan error DAN kuotanya dikembalikan; global tetap terpakai', async () => {
  const w = world({ PUBLIC_USER_DAILY_LIMIT: '1' }, () => { throw Object.assign(new Error('boom'), { status: 500 }); });
  const r = await w.send();
  assert.match(r.replies[0], /bermasalah/);
  assert.equal(w.storage.usage.count('2026-12-30', 'user', 'U1'), 0);
  assert.equal(w.storage.usage.count('2026-12-30', 'global', 'all'), 1);
  const row = w.storage.usage.getLedger(1);
  assert.equal(row.status, 'failed');
  assert.ok(row.attempts >= 1, 'setiap percobaan provider dicatat, termasuk fallback antar model');
  assert.equal(row.attempts, row.attemptLog.length);
  assert.ok(row.attemptLog.every((a) => a.ok === false && a.status === 500));
  assert.equal(row.reason, 'all_failed');
});

test('kill switch menolak sebelum kuota: tidak ada reservasi dibuat', async () => {
  const w = world();
  createKillSwitch({ storage: w.storage }).setMode('pause', { actorId: 'OWN' });
  const r = await w.send();
  assert.match(r.replies[0], /dijeda/);
  assert.equal(w.storage.usage.count('2026-12-30', 'global', 'all'), 0);
  assert.equal(w.provider.calls, 0);
});

test('provider dinonaktifkan di tengah jalan sebelum percobaan pertama -> reservasi dibatalkan, kuota kembali', async () => {
  const w = world({ PUBLIC_USER_DAILY_LIMIT: '1' });
  createKillSwitch({ storage: w.storage }).setProviderEnabled('groq', false, { actorId: 'OWN' });
  const r = await w.send();
  assert.match(r.replies[0], /Tidak ada provider AI yang aktif/);
  assert.equal(w.storage.usage.count('2026-12-30', 'user', 'U1'), 0);
});

test('Trusted tanpa kuota harian; batas global tetap menghentikan semua', async () => {
  const w = world({ GLOBAL_DAILY_REQUEST_LIMIT: '5' });
  w.trusted.add('TR', { actorId: 'OWN' });
  for (let k = 0; k < 5; k++) assert.deepEqual((await w.send({ userId: 'TR' })).replies, ['jawaban AI']);
  const over = await w.send({ userId: 'TR' });
  assert.match(over.dms[0], /mencapai batas harian/);
  assert.equal(w.provider.calls, 5);
});

test('anggota server utama: 40/hari; kuota hari baru setelah 00:00 UTC', async () => {
  const w = world({ OWNER_GUILD_USER_DAILY_LIMIT: '2' });
  await w.send({ guildId: OG }); await w.send({ guildId: OG });
  assert.match((await w.send({ guildId: OG })).dms[0], /Batas AI harian/);
  w.tick(12 * 60 * 60 * 1000); // 12:00 UTC -> 00:00 UTC hari berikutnya
  assert.deepEqual((await w.send({ guildId: OG })).replies, ['jawaban AI']);
});

test('database rusak saat memesan kuota -> AI ditolak, provider tidak dipanggil', async () => {
  const w = world();
  w.storage.db.exec('DROP TABLE usage_daily');
  const r = await w.send();
  assert.equal(w.provider.calls, 0);
  assert.match(r.dms[0] ?? r.replies[0], /tidak tersedia/);
});
