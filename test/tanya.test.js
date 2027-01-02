'use strict';
/* /tanya: jalur AI tunggal, penolakan ephemeral sebelum defer, jawaban publik, pesan panjang dipecah, tanpa ping. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const silent = { log() {}, warn() {}, error() {} };
const OWNER = 'OWNER1';
const HOME = '900000000000000001';
const G = '100000000000000001';

const orig = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'discord.js') {
    const B = () => { const p = new Proxy({}, { get: (_t, k) => (k === 'toJSON' ? () => ({ name: 'tanya' }) : () => p) }); return p; };
    return { SlashCommandBuilder: B, MessageFlags: { Ephemeral: 64 } };
  }
  return orig.call(this, request, ...rest);
};
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy, MESSAGES } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');
const { createAsk } = require('../src/ai/ask');
const { createQuotaNotifier } = require('../src/discord/quotaNotice');
const { createTanya } = require('../src/discord/tanya');
const { generateWithFallback } = require('../src/ai/router');
Module._load = orig;

function setup({ env = {}, reply = () => 'jawaban' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-tanya-'));
  const storage = initStorage({ dbPath: path.join(dir, 't.sqlite'), log: silent });
  const t = Date.UTC(2026, 11, 30, 12);
  const e = { PUBLIC_USER_RPM: '100', ...env };
  const killSwitch = createKillSwitch({ storage });
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch, ownerGuildId: HOME, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: HOME, env: e, now: () => t, log: silent });
  const provider = { id: 'groq-1', type: 'groq', calls: 0 };
  provider.generateReply = async () => { provider.calls++; return reply(provider.calls); };
  const ask = createAsk({ providers: [provider], policy, usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', log: silent });
  const quotaNotifier = createQuotaNotifier({ repoUrl: '', now: () => t });
  const tanya = createTanya({ ask, quotaNotifier, ownerId: OWNER, log: silent });
  return { storage, provider, tanya, killSwitch, usage };
}

function slash({ guildId = G, userId = 'U1', prompt = 'halo', channelId = 'C1' } = {}) {
  const i = {
    commandName: 'tanya', guildId, channelId, user: { id: userId }, replies: [], edits: [], follow: [], deferred: false, replied: false,
    isChatInputCommand: () => true, isButton: () => false,
    options: { getString: () => prompt },
    reply: async (m) => { i.replies.push(m); i.replied = true; },
    deferReply: async () => { i.deferred = true; },
    editReply: async (m) => { i.edits.push(m); },
    followUp: async (m) => { i.follow.push(m); },
  };
  return i;
}

test('/tanya: jawaban diterima -> defer, editReply publik, tanpa ping', async () => {
  const s = setup();
  const i = slash();
  assert.equal(await s.tanya.handle(i), true);
  assert.equal(i.deferred, true);
  assert.equal(i.replies.length, 0, 'tidak ada balasan ephemeral saat diterima');
  assert.equal(i.edits[0].content, 'jawaban');
  assert.deepEqual(i.edits[0].allowedMentions, { parse: [] });
  assert.equal(s.provider.calls, 1);
  assert.equal(s.storage.usage.getLedger(1).entry, 'slash');
  assert.equal(s.storage.usage.getLedger(1).status, 'success');
});

test('/tanya: jawaban panjang dipecah ke followUp', async () => {
  const s = setup({ reply: () => 'a'.repeat(2500) });
  const i = slash();
  await s.tanya.handle(i);
  assert.equal(i.edits.length, 1);
  assert.ok(i.follow.length >= 1);
  assert.equal(i.edits[0].content.length + i.follow.map((f) => f.content.length).reduce((a, b) => a + b, 0), 2500);
});

test('/tanya: kuota habis -> ephemeral SEBELUM defer, provider tidak dipanggil', async () => {
  const s = setup({ env: { PUBLIC_USER_DAILY_LIMIT: '1' } });
  await s.tanya.handle(slash());
  const i = slash();
  await s.tanya.handle(i);
  assert.equal(i.deferred, false);
  assert.equal(i.replies[0].flags, 64);
  assert.match(i.replies[0].content, /Batas AI harian tercapai/);
  assert.equal(s.provider.calls, 1);
});

test('/tanya: server disabled -> ephemeral singkat, bukan diam', async () => {
  const s = setup();
  s.storage.guilds.setStatus(G, 'disabled', { actorId: OWNER });
  const i = slash();
  await s.tanya.handle(i);
  assert.match(i.replies[0].content, /tidak aktif di server ini/);
  assert.equal(s.provider.calls, 0);
});

test('/tanya: di luar server (DM) ditolak tanpa provider', async () => {
  const s = setup();
  const i = slash({ guildId: null });
  await s.tanya.handle(i);
  assert.equal(i.replies[0].content, MESSAGES.dm);
  assert.equal(s.provider.calls, 0);
});

test('/tanya: semua provider gagal -> pesan jujur, kuota user kembali', async () => {
  const s = setup({ env: { PUBLIC_USER_DAILY_LIMIT: '1' }, reply: () => { throw Object.assign(new Error('boom'), { status: 500 }); } });
  const i = slash();
  await s.tanya.handle(i);
  assert.match(i.edits[0].content, /bermasalah/);
  assert.equal(s.storage.usage.count('2026-12-30', 'user', 'U1'), 0);
});

test('/tanya: kill switch pause -> ephemeral, tidak ada reservasi', async () => {
  const s = setup();
  s.killSwitch.setMode('pause', { actorId: OWNER });
  const i = slash();
  await s.tanya.handle(i);
  assert.match(i.replies[0].content, /dijeda/);
  assert.equal(s.storage.usage.count('2026-12-30', 'global', 'all'), 0);
});

test('/tanya: prompt kosong ditolak; interaksi lain diabaikan', async () => {
  const s = setup();
  const empty = slash({ prompt: '   ' });
  await s.tanya.handle(empty);
  assert.match(empty.replies[0].content, /Tulis pertanyaanmu/);
  assert.equal(s.provider.calls, 0);
  assert.equal(await s.tanya.handle({ commandName: 'model', isChatInputCommand: () => true, isButton: () => false }), false);
});

test('ask.abandon: reservasi yang tidak pernah dijalankan mengembalikan kuota', () => {
  const s = setup({ env: { PUBLIC_USER_DAILY_LIMIT: '1' } });
  const ask = createAsk({ providers: [s.provider], policy: createPolicy({ requireConsent: false,  storage: s.storage, killSwitch: createKillSwitch({ storage: s.storage }), ownerGuildId: HOME, now: () => Date.UTC(2026, 11, 30) }), usage: s.usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', log: silent });
  const prep = ask.prepare({ guildId: G, userId: 'U9', channelId: 'C', entry: 'prefix' });
  assert.equal(prep.ok, true);
  assert.equal(s.storage.usage.count('2026-12-30', 'user', 'U9'), 1);
  ask.abandon(prep.ticket);
  assert.equal(s.storage.usage.count('2026-12-30', 'user', 'U9'), 0);
  ask.abandon(prep.ticket);
  assert.equal(s.storage.usage.count('2026-12-30', 'global', 'all'), 0);
});

// ---- Vision lewat /tanya ----
const { createVision } = require('../src/ai/vision');
const fxImg = require('./helpers/imageFixtures');

function visionWorld({ guildStatus = 'authorized', env = {}, fetchBuf = fxImg.png(32, 32) } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-tv-'));
  const storage = initStorage({ dbPath: path.join(dir, 'v.sqlite'), log: silent });
  if (guildStatus) storage.guilds.setStatus(G, guildStatus, { actorId: OWNER });
  const t = Date.UTC(2026, 11, 30, 12);
  const e = { PUBLIC_USER_RPM: '100', ...env };
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch: createKillSwitch({ storage }), ownerGuildId: HOME, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: HOME, env: e, now: () => t, log: silent });
  const seen = [];
  const provider = { id: 'gemini-1', type: 'gemini', generateReply: async (s, h, m, modelId, o) => { seen.push({ modelId, images: o?.images }); return 'lihat: kucing'; } };
  const ask = createAsk({ providers: [provider], policy, usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', log: silent });
  const fetchImpl = async () => { const q = [fetchBuf]; return { status: 200, ok: true, headers: { get: () => null }, body: { getReader: () => ({ read: async () => (q.length ? { done: false, value: q.shift() } : { done: true }), cancel: async () => {} }) } }; };
  const vision = createVision({ env: e, fetchImpl, log: silent });
  const tanya = createTanya({ ask, quotaNotifier: createQuotaNotifier({ repoUrl: '' }), ownerId: OWNER, vision, log: silent });
  return { storage, seen, tanya };
}
function slashWith(atts = {}, over = {}) {
  const i = slash(over);
  i.options = { getString: () => over.prompt ?? 'apa ini?', getAttachment: (n) => atts[n] ?? null };
  return i;
}
const A = (over = {}) => ({ url: 'https://cdn.discordapp.com/attachments/1/2/k.png?ex=a', size: 500, contentType: 'image/png', name: 'k.png', ...over });

test('/tanya gambar: server authorized -> gambar dikirim ke model vision, 2 slot, jawaban publik', async () => {
  const w = visionWorld();
  const i = slashWith({ gambar: A(), gambar_2: A() });
  await w.tanya.handle(i);
  assert.equal(i.deferred, true);
  assert.equal(i.edits[0].content, 'lihat: kucing');
  assert.equal(w.seen[0].images.length, 2);
  assert.equal(w.storage.usage.count('2026-12-30', 'global', 'all'), 2);
});

test('/tanya gambar: server public -> ephemeral "tidak aktif", tanpa defer dan tanpa unduhan', async () => {
  const w = visionWorld({ guildStatus: null });
  const i = slashWith({ gambar: A() });
  await w.tanya.handle(i);
  assert.equal(i.deferred, false);
  assert.equal(i.replies[0].flags, 64);
  assert.match(i.replies[0].content, /Analisis gambar tidak aktif/);
  assert.equal(w.seen.length, 0);
});

test('/tanya gambar: format salah / terlalu banyak / host asing -> ephemeral sebelum defer', async () => {
  const w = visionWorld();
  const gif = slashWith({ gambar: A({ contentType: 'image/gif', name: 'a.gif' }) });
  await w.tanya.handle(gif);
  assert.match(gif.replies[0].content, /Format gambar tidak didukung/);
  const evil = slashWith({ gambar: A({ url: 'https://evil.example.com/a.png' }) });
  await w.tanya.handle(evil);
  assert.match(evil.replies[0].content, /tidak diizinkan/);
  assert.equal(evil.deferred, false);
  assert.equal(w.seen.length, 0);
});

test('/tanya gambar: berkas palsu setelah defer -> editReply jelas dan kuota kembali', async () => {
  const w = visionWorld({ fetchBuf: Buffer.from('<html>palsu</html>'.padEnd(60)) });
  const i = slashWith({ gambar: A() });
  await w.tanya.handle(i);
  assert.equal(i.deferred, true);
  assert.match(i.edits[0].content, /Format gambar tidak didukung/);
  assert.equal(w.storage.usage.count('2026-12-30', 'global', 'all'), 0);
  assert.equal(w.seen.length, 0);
});

test('/tanya gambar: kuota user 3/hari -> gambar kedua ditolak ephemeral dengan catatan 2 slot', async () => {
  const w = visionWorld({ env: { PUBLIC_USER_DAILY_LIMIT: '3' } });
  await w.tanya.handle(slashWith({ gambar: A() }));
  const i = slashWith({ gambar: A() });
  await w.tanya.handle(i);
  assert.equal(i.deferred, false);
  assert.match(i.replies[0].content, /memakai 2 slot/);
});
