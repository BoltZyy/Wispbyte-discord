'use strict';
/* Gemini Decisions (REST): mode off/shadow/active, cakupan, semua fallback ke router lokal, anggaran, dan kerahasiaan key. */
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
const { createHealth } = require('../src/ai/health');
const { createDecisions, ENDPOINT, DECISION_MODEL, HEALTH_ID } = require('../src/ai/decisions');
const { buildProviderModelPlan } = require('../src/ai/router');

const KEY = 'AIzaSECRETKEYVALUE123';
const G = '100000000000000001';
const PUB = '100000000000000009';
const HOME = '900000000000000001';
const silent = { log() {}, warn() {}, error() {} };
const captured = { logs: [] };
const logger = { log: (m) => captured.logs.push(String(m)), warn: (m) => captured.logs.push(String(m)), error: (m) => captured.logs.push(String(m)) };

const okBody = (choice, confidence = 0.9) => ({ answers: { category: { type: 'choice', choice, confidence, probabilities: {}, } }, usage: { total_output_tokens: 0 } });
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function world({ env = {}, fetchImpl, decisionMode = 'shadow', routerEnabled = true } = {}) {
  // decisionMode 'off' dikirim eksplisit; undefined tidak dipakai sebagai 'off'.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-dec-'));
  const storage = initStorage({ dbPath: path.join(dir, 'd.sqlite'), log: silent });
  storage.guilds.setStatus(G, 'authorized', { actorId: 'OWN' });
  const t = Date.UTC(2026, 11, 30, 12);
  const e = { PUBLIC_USER_RPM: '100', DECISIONS_MODE: decisionMode, ...env };
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch: createKillSwitch({ storage }), ownerGuildId: HOME, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: HOME, env: e, now: () => t, log: silent });
  const health = createHealth({ now: () => t, log: silent });
  const fetchCalls = [];
  const fetchFn = async (url, opts) => { fetchCalls.push({ url, opts }); return fetchImpl ? fetchImpl(url, opts) : resp(200, okBody('coding')); };
  const decisions = createDecisions({ apiKey: KEY, env: e, fetchImpl: fetchFn, health, usage, log: logger });
  const seen = [];
  const mk = (id, type) => ({ id, type, generateReply: async (s, h, m, modelId) => { seen.push(modelId); return 'ok'; } });
  const providers = [mk('gemini-1', 'gemini'), mk('groq-1', 'groq')];
  const ask = createAsk({ providers, policy, usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', health, decisions, routerEnabled, log: logger });
  const run = async ({ guildId = G, userMessage = 'halo', imageCount = 0 } = {}) => {
    seen.length = 0;
    const prep = ask.prepare({ guildId, userId: 'U1', channelId: 'C', entry: 'prefix', userMessage, imageCount: 0 });
    if (!prep.ok) return prep;
    return ask.run(prep.ticket, { userMessage });
  };
  return { storage, usage, run, fetchCalls, seen, health, decisions, t };
}
const counts = (w) => w.usage.today().decisions;

test('mode off (default): tidak ada panggilan jaringan sama sekali', async () => {
  const w = world({ decisionMode: 'off' });
  await w.run();
  assert.equal(w.fetchCalls.length, 0);
  assert.equal(w.decisions.enabled, false);
});

test('tanpa key: mati walaupun mode shadow', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-dec-nk-'));
  const storage = initStorage({ dbPath: path.join(dir, 'n.sqlite'), log: silent });
  const d = createDecisions({ apiKey: undefined, env: { DECISIONS_MODE: 'shadow' }, usage: createUsage({ storage, log: silent }), log: silent });
  assert.equal(d.enabled, false);
  storage.close();
});

test('request: endpoint v1beta/decisions, model gemini-decision-2, key hanya di header, tanpa URL key', async () => {
  const w = world();
  await w.run({ userMessage: 'Jelaskan perbedaan TCP dan UDP' });
  const c = w.fetchCalls[0];
  assert.equal(c.url, ENDPOINT);
  assert.ok(!c.url.includes(KEY), 'key tidak ada di URL');
  assert.equal(c.opts.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(c.opts.body);
  assert.equal(body.model, DECISION_MODEL);
  assert.equal(body.questions.category.type, 'choice');
  assert.deepEqual(Object.keys(body.questions.category.criteria).sort(), ['coding', 'complex', 'general', 'simple']);
  assert.ok(c.opts.signal, 'timeout terpasang');
});

test('shadow: routing TETAP lokal; kesepakatan dihitung; keputusan tercatat di log tanpa isi pesan', async () => {
  const w = world({ fetchImpl: async () => resp(200, okBody('simple', 0.95)) });
  const r = await w.run({ userMessage: 'halo' }); // lokal: simple
  assert.equal(r.ok, true);
  assert.equal(counts(w).agree, 1);
  assert.equal(counts(w).calls, 1);
  assert.ok(captured.logs.some((l) => /\[Decisions\] tier=authorized lokal=simple status=shadow:sepakat decision=simple conf=0\.95/.test(l)));
  assert.ok(!captured.logs.some((l) => l.includes('halo') && l.includes('Decisions')), 'isi pesan tidak dicatat');
});

test('shadow: perbedaan dihitung "beda", routing tetap', async () => {
  const w = world({ fetchImpl: async () => resp(200, okBody('complex', 0.9)) });
  await w.run({ userMessage: 'halo' });
  assert.equal(counts(w).differ, 1);
});

test('active: kategori Decisions dipakai untuk mengurutkan model (confidence di atas ambang)', async () => {
  const w = world({ decisionMode: 'active', fetchImpl: async () => resp(200, okBody('complex', 0.9)) });
  await w.run({ userMessage: 'halo' });
  assert.ok(['gemini-3.6-flash', 'openai/gpt-oss-120b'].includes(w.seen[0]) || w.seen[0] === 'gemini-3.6-flash', `kuat dulu: ${w.seen[0]}`);
});

test('confidence rendah -> fallback lokal, tidak memengaruhi routing', async () => {
  const w = world({ decisionMode: 'active', env: { DECISIONS_MIN_CONFIDENCE: '0.8' }, fetchImpl: async () => resp(200, okBody('complex', 0.4)) });
  await w.run({ userMessage: 'halo' });
  assert.equal(counts(w).fallback, 1);
  assert.equal(counts(w).agree + counts(w).differ, 0);
});

test('HTTP 429 -> fallback; cooldown kesehatan memblokir panggilan berikutnya (tanpa memanggil Google)', async () => {
  const w = world({ fetchImpl: async () => resp(429, { error: { message: 'quota' } }) });
  const r1 = await w.run({ userMessage: 'halo' });
  assert.equal(r1.ok, true, 'jawaban chat tetap berhasil');
  assert.equal(counts(w).fallback, 1);
  assert.equal(w.health.snapshot().find((h) => h.id === HEALTH_ID).lastClass, 'rate_limit');
  await w.run({ userMessage: 'halo lagi' });
  assert.equal(w.fetchCalls.length, 1, 'cooldown: tidak ada panggilan kedua');
});

test('HTTP 400 (termasuk safety) -> fallback tanpa hukuman kesehatan', async () => {
  const w = world({ fetchImpl: async () => resp(400, { error: { code: 'safety', message: 'blocked' } }) });
  const r = await w.run({ userMessage: 'halo' });
  assert.equal(r.ok, true);
  assert.equal(counts(w).fallback, 1);
  assert.equal(w.health.snapshot().length, 0, 'bad_request tidak menghukum provider');
});

test('timeout -> fallback; jawaban chat tetap berjalan', async () => {
  // AbortSignal.timeout memakai timer yang di-unref; di produksi request HTTP menjaga proses tetap hidup.
  // Di tes, timer penahan ini menjaga event loop selama menunggu abort.
  const hangsUntilAbort = (url, opts) => new Promise((_, rej) => {
    const keepAlive = setTimeout(() => {}, 500);
    opts.signal.addEventListener('abort', () => { clearTimeout(keepAlive); rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' })); });
  });
  const w = world({ env: { DECISIONS_TIMEOUT_MS: '30' }, fetchImpl: hangsUntilAbort });
  const r = await w.run({ userMessage: 'halo' });
  assert.equal(r.ok, true);
  assert.equal(counts(w).fallback, 1);
});

test('JSON rusak / bentuk tidak sesuai / kategori di luar enum -> fallback', async () => {
  const bad = [
    async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } }),
    async () => resp(200, { answers: { category: { type: 'noul', noul: 0.9, confidence: 0.9 } } }),
    async () => resp(200, okBody('admin_mode', 0.99)),
    async () => resp(200, { answers: {} }),
  ];
  for (const fetchImpl of bad) {
    const w = world({ fetchImpl });
    await w.run({ userMessage: 'halo' });
    assert.equal(counts(w).fallback, 1);
  }
});

test('anggaran harian Decisions habis -> tidak ada panggilan baru; fallback', async () => {
  const w = world({ env: { DECISIONS_DAILY_LIMIT: '1' } });
  await w.run({ userMessage: 'satu' });
  await w.run({ userMessage: 'dua' });
  assert.equal(w.fetchCalls.length, 1);
  assert.equal(counts(w).calls, 1);
});

test('cakupan home_authorized: server public tidak pernah mengirim ke Decisions', async () => {
  const w = world();
  const r = await w.run({ guildId: PUB, userMessage: 'halo' });
  assert.equal(r.ok, true, 'server public tetap dijawab (PUBLIC_ACCESS terbuka)');
  assert.equal(w.fetchCalls.length, 0, 'tetapi Decisions tidak dipanggil di luar cakupan');
  assert.equal(counts(w).calls, 0);
});

test('cakupan: hanya owner dan authorized; public dan disabled tidak', () => {
  const w = world();
  assert.equal(w.decisions.inScope('authorized'), true);
  assert.equal(w.decisions.inScope('owner'), true);
  assert.equal(w.decisions.inScope('public'), false);
  assert.equal(w.decisions.inScope('disabled'), false);
});

test('gambar (vision): permintaan bergambar TIDAK pernah dikirim ke Decisions', async () => {
  const w = world();
  const img = { mimeType: 'image/png', data: Buffer.from('x'), bytes: 1, width: 1, height: 1 };
  const fresh = createAsk({
    providers: [{ id: 'gemini-1', type: 'gemini', generateReply: async () => 'ok' }],
    policy: createPolicy({ requireConsent: false,  storage: w.storage, killSwitch: createKillSwitch({ storage: w.storage }), ownerGuildId: HOME, env: { PUBLIC_USER_RPM: '100' }, now: () => w.t }),
    usage: w.usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', health: w.health,
    decisions: w.decisions, log: logger,
  });
  const p = fresh.prepare({ guildId: G, userId: 'UV', channelId: 'C', entry: 'prefix', userMessage: 'lihat', imageCount: 1 });
  assert.equal(p.ok, true, p.message);
  const r = await fresh.run(p.ticket, { userMessage: 'lihat', loadImages: async () => [img] });
  assert.equal(r.ok, true);
  assert.equal(w.fetchCalls.length, 0);
});

test('tiap percobaan Decisions dihitung di anggaran; gagal tidak pernah menghentikan jawaban', async () => {
  const w = world({ fetchImpl: async () => { throw new TypeError(`fetch failed for key ${KEY}`); } });
  const r = await w.run({ userMessage: 'halo' });
  assert.equal(r.ok, true);
  assert.equal(counts(w).calls, 1);
  assert.equal(counts(w).fallback, 1);
});

test('kerahasiaan: key dan isi pesan tidak muncul di log, ledger, atau riwayat', async () => {
  const w = world({ fetchImpl: async () => { throw new Error(`boom ${KEY} isi rahasia`); } });
  await w.run({ userMessage: 'pesan rahasia 123' });
  const blob = JSON.stringify(captured.logs) + JSON.stringify(w.storage.usage.getLedger(1));
  assert.ok(!blob.includes(KEY), 'key tidak bocor');
  assert.ok(!blob.includes('pesan rahasia 123'), 'isi pesan tidak bocor');
});

test('log status: setiap permintaan punya alasan yang jelas (off, cakupan, gambar, fallback)', async () => {
  const off = world({ decisionMode: 'off' });
  await off.run({ userMessage: 'halo' });
  assert.ok(captured.logs.some((l) => l.includes('status=off')));

  captured.logs.length = 0;
  const pub = world();
  await pub.run({ guildId: PUB, userMessage: 'halo' });
  assert.ok(captured.logs.some((l) => l.includes('tier=public') && l.includes('status=skip:cakupan(public)')));

  captured.logs.length = 0;
  const cap = world({ env: { DECISIONS_DAILY_LIMIT: '1' } });
  await cap.run({ userMessage: 'satu' });
  await cap.run({ userMessage: 'dua' });
  assert.ok(captured.logs.some((l) => l.includes('status=fallback:cap')), 'anggaran habis terlihat di log');

  captured.logs.length = 0;
  const cool = world({ fetchImpl: async () => resp(429, { error: { message: 'quota' } }) });
  await cool.run({ userMessage: 'satu' });
  await cool.run({ userMessage: 'dua' });
  assert.ok(captured.logs.some((l) => l.includes('status=fallback:http_429')));
  assert.ok(captured.logs.some((l) => l.includes('status=fallback:cooldown')), 'cooldown terlihat di log');
});

test('log: tidak ada isi pesan dan tidak ada key di baris status', async () => {
  captured.logs.length = 0;
  const w = world({ fetchImpl: async () => resp(200, okBody('simple', 0.9)) });
  await w.run({ userMessage: 'rahasia 987' });
  const lines = captured.logs.filter((l) => l.includes('[Decisions]'));
  assert.ok(lines.length >= 1);
  assert.ok(lines.every((l) => !l.includes('rahasia 987') && !l.includes(KEY)));
});
