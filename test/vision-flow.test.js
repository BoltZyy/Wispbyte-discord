'use strict';
/* Vision end-to-end tanpa Discord asli: aturan server, bobot kuota, reply-image, kegagalan unduh, riwayat. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');
const { createAsk } = require('../src/ai/ask');
const { createVision } = require('../src/ai/vision');
const { createQuotaNotifier } = require('../src/discord/quotaNotice');
const { registerMessageHandler } = require('../src/discord/messages');
const { conversations } = require('../src/core/conversations');
const { buildProviderModelPlan, filterPlanForImages, generateWithFallback } = require('../src/ai/router');
const fx = require('./helpers/imageFixtures');

const silent = { log() {}, warn() {}, error() {} };
const HOME = '900000000000000001';
const AUTH = '100000000000000001';
const PUB = '100000000000000009';
const URL_OK = 'https://cdn.discordapp.com/attachments/1/2/foto.png?ex=abc';
const att = (over = {}) => ({ url: URL_OK, size: 500, contentType: 'image/png', name: 'foto.png', ...over });
const coll = (list) => ({ values: () => list.values() });

function fetchOk(buf = fx.png(64, 64)) {
  const f = async () => {
    f.calls++;
    const q = [buf];
    return { status: 200, ok: true, headers: { get: () => null }, body: { getReader: () => ({ read: async () => (q.length ? { done: false, value: q.shift() } : { done: true }), cancel: async () => {} }) } };
  };
  f.calls = 0;
  return f;
}

function world({ env = {}, fetchImpl = fetchOk(), replyImpl = () => 'jawaban' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-vf-'));
  const storage = initStorage({ dbPath: path.join(dir, 'v.sqlite'), log: silent });
  storage.guilds.setStatus(AUTH, 'authorized', { actorId: 'OWN' });
  const t = Date.UTC(2026, 11, 30, 12);
  const e = { PUBLIC_USER_RPM: '100', ...env };
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch: createKillSwitch({ storage }), ownerGuildId: HOME, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: HOME, env: e, now: () => t, log: silent });
  const calls = [];
  const mk = (id, type) => ({ id, type, generateReply: async (sys, hist, msg, modelId, opts) => { calls.push({ id, modelId, msg, images: opts?.images }); return replyImpl(calls.length); } });
  const providers = [mk('gemini-1', 'gemini'), mk('groq-1', 'groq')];
  const vision = createVision({ env: e, fetchImpl, log: silent });
  const modelConfig = { activeProviderType: null, activeModelId: null };
  const ask = createAsk({ providers, policy, usage, modelConfig, systemPrompt: 'x', log: silent });
  const handlers = [];
  registerMessageHandler({ user: { id: 'BOT' }, on: (_ev, fn) => handlers.push(fn) }, providers, {
    prefix: '!tanya', systemPrompt: 'x', wordFilter: null, policy, usage, ask, vision, quotaNotifier: createQuotaNotifier({ now: () => t }),
  });
  const send = async ({ guildId = AUTH, userId = 'U1', content = '!tanya lihat ini', attachments = [att()], reference = null, fetchReplied = null, dmOk = true } = {}) => {
    const out = { replies: [], dms: [] };
    const channel = { id: `C-${guildId}`, sendTyping: async () => {}, messages: { fetch: fetchReplied || (async () => { throw new Error('tidak ada'); }) } };
    await handlers[0]({
      author: { id: userId, bot: false, send: async (m) => { if (!dmOk) throw new Error('DM tertutup'); out.dms.push(m); } },
      content, guildId, channelId: channel.id, channel, reference, attachments: coll(attachments), mentions: { has: () => false },
      reply: async (m) => { out.replies.push(m); }, react: async () => {},
    });
    return out;
  };
  return { storage, calls, send, fetchImpl, vision, ask, policy, usage, providers };
}
const used = (w, scope, id) => w.storage.usage.count('2026-12-30', scope, id);

test('server public: gambar ditolak jelas, provider/unduhan tidak jalan, tidak ada reservasi', async () => {
  const w = world();
  const r = await w.send({ guildId: PUB });
  assert.match(r.replies[0], /Analisis gambar tidak aktif di server ini/);
  assert.equal(w.calls.length, 0);
  assert.equal(w.fetchImpl.calls, 0);
  assert.equal(used(w, 'global', 'all'), 0);
});

test('server authorized: gambar diunduh, dikirim hanya ke model vision, memakai 2 slot, tercatat tanpa isi gambar', async () => {
  const w = world();
  const r = await w.send();
  assert.deepEqual(r.replies, ['jawaban']);
  assert.equal(w.calls.length, 1);
  const c = w.calls[0];
  assert.ok(['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'qwen/qwen3.8-27b'].includes(c.modelId), `model vision: ${c.modelId}`);
  assert.equal(c.images.length, 1);
  assert.equal(c.images[0].mimeType, 'image/png');
  assert.ok(Buffer.isBuffer(c.images[0].data));
  assert.equal(used(w, 'global', 'all'), 2);
  assert.equal(used(w, 'user', 'U1'), 2);
  assert.equal(used(w, 'guild', AUTH), 2);
  const row = w.storage.usage.getLedger(1);
  assert.deepEqual([row.weight, row.imageCount, row.status], [2, 1, 'success']);
  assert.ok(row.imageBytes > 0);
  assert.ok(!JSON.stringify(row).includes('cdn.discordapp'), 'URL tidak disimpan');
});

test('riwayat percakapan menyimpan teks + penanda, bukan isi gambar', async () => {
  const w = world();
  await w.send({ userId: 'UHIST' });
  const hist = conversations.get(`C-${AUTH}`, 'UHIST');
  assert.match(JSON.stringify(hist), /\[\+1 gambar\]/);
  assert.ok(!JSON.stringify(hist).includes('base64'));
});

test('server utama: gambar boleh; tanpa teks hanya gambar memakai prompt bawaan', async () => {
  const w = world();
  const r = await w.send({ guildId: HOME, content: '!tanya' });
  assert.deepEqual(r.replies, ['jawaban']);
  assert.equal(w.calls[0].msg, 'Jelaskan gambar ini.');
});

test('lampiran non-gambar (PDF) diabaikan: permintaan teks biasa, bobot 1', async () => {
  const w = world();
  await w.send({ attachments: [att({ contentType: 'application/pdf', name: 'a.pdf' })] });
  assert.equal(w.calls[0].images, undefined);
  assert.equal(used(w, 'global', 'all'), 1);
  assert.equal(w.fetchImpl.calls, 0);
});

test('reply ke pesan bergambar (milik siapa pun) + tag bot: gambar ikut dilihat model', async () => {
  const w = world();
  const fetchReplied = async (id) => { assert.equal(id, 'M1'); return { attachments: coll([att({ url: 'https://cdn.discordapp.com/attachments/9/9/lain.png?ex=1' })]) }; };
  const r = await w.send({ content: '!tanya ini apa?', attachments: [], reference: { messageId: 'M1', channelId: `C-${AUTH}`, guildId: AUTH }, fetchReplied });
  assert.deepEqual(r.replies, ['jawaban']);
  assert.equal(w.calls[0].images.length, 1);
});

test('reply lintas channel diabaikan; gagal mengambil pesan -> alur teks tetap jalan tanpa gambar', async () => {
  const w = world();
  // (fetchRepliedBotContext lama tetap boleh mengambil pesan untuk konteks teks; yang dijaga: gambarnya TIDAK ikut.)
  await w.send({ attachments: [], reference: { messageId: 'M1', channelId: 'CHANNEL-LAIN', guildId: AUTH }, fetchReplied: async () => ({ attachments: coll([att()]) }) });
  assert.equal(w.calls[0].images, undefined, 'gambar dari channel lain tidak dikirim ke model');
  assert.equal(w.fetchImpl.calls, 0, 'tidak ada unduhan');
  const w2 = world();
  const r = await w2.send({ attachments: [], reference: { messageId: 'M1', channelId: `C-${AUTH}` }, fetchReplied: async () => { throw new Error('Unknown Message'); } });
  assert.deepEqual(r.replies, ['jawaban']);
  assert.equal(w2.calls[0].images, undefined);
});

test('gambar sendiri + gambar reply digabung dan dibatasi 3; lebih dari itu ditolak sebelum kuota', async () => {
  const w = world();
  const two = [att(), att()];
  const fetchReplied = async () => ({ attachments: coll([att(), att()]) });
  const r = await w.send({ attachments: two, reference: { messageId: 'M1', channelId: `C-${AUTH}` }, fetchReplied });
  assert.match(r.replies[0], /Maksimal 3 gambar/);
  assert.equal(w.calls.length, 0);
  assert.equal(used(w, 'global', 'all'), 0);
  assert.equal(w.fetchImpl.calls, 0);
});

test('gagal unduh gambar: pesan jelas, provider tidak dipanggil, kuota 2 slot KEMBALI penuh', async () => {
  const bad = async () => ({ status: 500, ok: false, headers: { get: () => null }, body: null });
  const w = world({ fetchImpl: bad });
  const r = await w.send();
  assert.match(r.replies[0], /Gagal mengambil gambar/);
  assert.equal(w.calls.length, 0);
  assert.deepEqual([used(w, 'global', 'all'), used(w, 'user', 'U1'), used(w, 'guild', AUTH)], [0, 0, 0]);
  assert.equal(w.storage.usage.getLedger(1).status, 'cancelled');
});

test('berkas palsu (teks bernama .png) ditolak setelah diunduh, kuota kembali', async () => {
  const w = world({ fetchImpl: fetchOk(Buffer.from('<html>bukan gambar</html>'.padEnd(60))) });
  const r = await w.send();
  assert.match(r.replies[0], /Format gambar tidak didukung/);
  assert.equal(w.calls.length, 0);
  assert.equal(used(w, 'global', 'all'), 0);
});

test('kuota berbobot: user 3/hari -> 1 permintaan gambar (2) lalu gambar kedua ditolak, teks (1) masih boleh', async () => {
  const w = world({ env: { PUBLIC_USER_DAILY_LIMIT: '3' } });
  assert.deepEqual((await w.send({ userId: 'UW' })).replies, ['jawaban']);
  const denied = await w.send({ userId: 'UW' });
  assert.equal(w.calls.length, 1);
  assert.match(denied.dms[0], /memakai 2 slot/);
  assert.deepEqual((await w.send({ userId: 'UW', attachments: [] })).replies, ['jawaban']);
  assert.equal(used(w, 'user', 'UW'), 3);
});

test('semua provider gagal setelah unduhan: kuota user/server kembali, global tetap, ukuran gambar tercatat', async () => {
  const w = world({ replyImpl: () => { throw Object.assign(new Error('boom'), { status: 500 }); } });
  const r = await w.send();
  assert.match(r.replies[0], /bermasalah/);
  assert.equal(used(w, 'user', 'U1'), 0);
  assert.equal(used(w, 'global', 'all'), 2);
  const row = w.storage.usage.getLedger(1);
  assert.equal(row.status, 'failed');
  assert.ok(row.imageBytes > 0);
});

test('rencana model: gambar hanya ke model bertanda vision; gpt-oss dan model manual tidak pernah', () => {
  const groq = { id: 'g', type: 'groq' };
  const gem = { id: 'm', type: 'gemini' };
  const orr = { id: 'o', type: 'openrouter' };
  const plan = buildProviderModelPlan([groq, gem, orr], null, { imageCount: 1, imageBytes: 1000 });
  const ids = plan.map((e) => e.modelId).sort();
  assert.deepEqual(ids, ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'openrouter/free', 'qwen/qwen3.8-27b']);
  assert.ok(plan.every((e) => e.vision === true));
  const manual = buildProviderModelPlan([gem], { activeProviderType: 'gemini', activeModelId: 'gemini-3.8-flash' }, { imageCount: 1, imageBytes: 1 });
  assert.ok(!manual.some((e) => e.modelId === 'gemini-3.8-flash'), 'model manual yang tidak terverifikasi vision dilewati');
});

test('rencana model: Groq dilewati bila total byte melewati batas base64-nya; maks gambar dihormati', () => {
  const groq = { id: 'g', type: 'groq' };
  const gem = { id: 'm', type: 'gemini' };
  const plan = buildProviderModelPlan([groq, gem], null);
  assert.ok(filterPlanForImages(plan, { imageCount: 1, imageBytes: 2_000_000 }).some((e) => e.provider.type === 'groq'));
  assert.ok(!filterPlanForImages(plan, { imageCount: 1, imageBytes: 3_500_000 }).some((e) => e.provider.type === 'groq'));
  assert.ok(!filterPlanForImages(plan, { imageCount: 4, imageBytes: 100 }).some((e) => e.provider.type === 'groq'));
});

test('router: gambar tidak pernah dikirim ke entri non-vision walau rencana disusun manual', async () => {
  const seen = [];
  const mk = (id) => ({ id, type: 'groq', generateReply: async (...a) => { seen.push(id); return 'ok'; } });
  const plan = [{ provider: mk('teks'), modelId: 'openai/gpt-oss-20b', vision: false }, { provider: mk('visi'), modelId: 'qwen/qwen3.8-27b', vision: true }];
  const res = await generateWithFallback(plan, 's', [], 'hi', null, { images: [{ mimeType: 'image/png', data: Buffer.alloc(4), bytes: 4 }] });
  assert.equal(res.providerId, 'visi');
  assert.deepEqual(seen, ['visi']);
});
