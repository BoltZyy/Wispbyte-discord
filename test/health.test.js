'use strict';
/* Tahap F: klasifikasi error, circuit breaker, integrasi router, batas percobaan, dan pesan saat semua cooldown. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHealth, classify } = require('../src/ai/health');
const { generateWithFallback } = require('../src/ai/router');
const { createAsk } = require('../src/ai/ask');
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');

const silent = { log() {}, warn() {}, error() {} };
const err = (status, message = 'x', extra = {}) => Object.assign(new Error(message), { status, ...extra });

function clock() { let t = 1_000_000; return { now: () => t, tick: (ms) => { t += ms; } }; }

test('classify: 429, 5xx, timeout, key, 404, 402, bad request, safety, jaringan, tak dikenal', () => {
  assert.equal(classify(err(429)), 'rate_limit');
  assert.equal(classify(err(503)), 'server');
  assert.equal(classify(new Error('timeout setelah 20000ms')), 'timeout');
  assert.equal(classify(err(401)), 'invalid_key');
  assert.equal(classify(err(400, 'API key not valid')), 'invalid_key');
  assert.equal(classify(err(404, 'model not found')), 'model_unavailable');
  assert.equal(classify(err(402)), 'quota');
  assert.equal(classify(err(400, 'invalid argument')), 'bad_request');
  assert.equal(classify(err(403, 'forbidden')), 'bad_request');
  assert.equal(classify(new Error('respons kosong atau diblokir')), 'safety');
  assert.equal(classify(Object.assign(new Error('boom'), { code: 'ECONNRESET' })), 'server');
  assert.equal(classify(new Error('aneh')), 'unknown');
});

test('429: cooldown 60 dtk setelah 1 kegagalan, lalu berlipat ganda; pulih setelah sukses', () => {
  const c = clock();
  const h = createHealth({ now: c.now, log: silent });
  assert.equal(h.isAvailable('groq-1', 'm'), true);
  h.recordFailure('groq-1', 'm', err(429));
  assert.equal(h.isAvailable('groq-1', 'm'), false);
  c.tick(59_000);
  assert.equal(h.isAvailable('groq-1', 'm'), false);
  c.tick(2_000);
  assert.equal(h.isAvailable('groq-1', 'm'), true, 'cooldown habis -> probe diizinkan');
  h.recordFailure('groq-1', 'm', err(429)); // probe gagal -> 120 dtk
  c.tick(119_000);
  assert.equal(h.isAvailable('groq-1', 'm'), false);
  c.tick(2_000);
  h.recordSuccess('groq-1', 'm');
  assert.deepEqual(h.snapshot(), []);
  h.recordFailure('groq-1', 'm', err(429)); // level kembali 0 setelah pulih
  assert.equal(h.snapshot()[0].cooldownRemainingMs, 60_000);
});

test('5xx butuh 3 kegagalan beruntun; timeout butuh 2; sukses di antaranya mereset', () => {
  const c = clock();
  const h = createHealth({ now: c.now, log: silent });
  h.recordFailure('p', 'm', err(500)); h.recordFailure('p', 'm', err(500));
  assert.equal(h.isAvailable('p', 'm'), true);
  assert.equal(h.snapshot()[0].state, 'degraded');
  h.recordSuccess('p', 'm');
  h.recordFailure('p', 'm', err(500)); h.recordFailure('p', 'm', err(500));
  assert.equal(h.isAvailable('p', 'm'), true, 'penghitung direset oleh sukses');
  h.recordFailure('p', 'm', err(500));
  assert.equal(h.isAvailable('p', 'm'), false);
  const h2 = createHealth({ now: c.now, log: silent });
  h2.recordFailure('q', 'm', new Error('timeout setelah 20000ms'));
  assert.equal(h2.isAvailable('q', 'm'), true);
  h2.recordFailure('q', 'm', new Error('timeout setelah 20000ms'));
  assert.equal(h2.isAvailable('q', 'm'), false);
});

test('key tidak valid: invalid_credential 15 menit; model tidak tersedia: hanya model itu', () => {
  const c = clock();
  const h = createHealth({ now: c.now, log: silent });
  h.recordFailure('gemini-1', 'a', err(401));
  assert.equal(h.snapshot()[0].state, 'invalid_credential');
  assert.equal(h.isAvailable('gemini-1', 'b'), false);
  c.tick(15 * 60_000 + 1);
  assert.equal(h.isAvailable('gemini-1', 'b'), true);
  const h2 = createHealth({ now: c.now, log: silent });
  h2.recordFailure('groq-1', 'dead-model', err(404, 'model not found'));
  assert.equal(h2.isAvailable('groq-1', 'dead-model'), false);
  assert.equal(h2.isAvailable('groq-1', 'other-model'), true, 'provider tetap sehat');
});

test('bad_request dan safety tidak menghukum provider', () => {
  const h = createHealth({ log: silent });
  for (let k = 0; k < 10; k++) { h.recordFailure('p', 'm', err(400, 'invalid argument')); h.recordFailure('p', 'm', new Error('diblokir')); }
  assert.equal(h.isAvailable('p', 'm'), true);
  assert.deepEqual(h.snapshot(), []);
});

function fake(id, type, impl) {
  const p = { id, type, calls: 0 };
  p.generateReply = async () => { p.calls++; return impl(); };
  return p;
}

test('router: provider cooldown dilewati tanpa dipanggil; yang sehat menjawab; sukses mencatat pemulihan', async () => {
  const h = createHealth({ log: silent });
  const a = fake('a', 'groq', () => { throw err(429); });
  const b = fake('b', 'groq', () => 'dari b');
  const plan = [{ provider: a, modelId: 'm1' }, { provider: b, modelId: 'm2' }];
  assert.equal((await generateWithFallback(plan, 's', [], 'hi', null, { health: h })).providerId, 'b');
  assert.equal(a.calls, 1);
  assert.equal((await generateWithFallback(plan, 's', [], 'hi', null, { health: h })).providerId, 'b');
  assert.equal(a.calls, 1, 'a sedang cooldown: tidak dipanggil lagi');
});

test('router: semua provider cooldown -> AI_UNAVAILABLE tanpa memanggil siapa pun', async () => {
  const h = createHealth({ log: silent });
  const a = fake('a', 'groq', () => { throw err(429); });
  const plan = [{ provider: a, modelId: 'm1' }];
  await assert.rejects(generateWithFallback(plan, 's', [], 'hi', null, { health: h }), /semua model|gagal|failed/i);
  await assert.rejects(generateWithFallback(plan, 's', [], 'hi', null, { health: h }), (e) => e.code === 'AI_UNAVAILABLE');
  assert.equal(a.calls, 1);
});

test('router: batas percobaan per pesan (maxAttempts) menghentikan rantai', async () => {
  const ps = [1, 2, 3, 4, 5].map((n) => fake(`p${n}`, 'groq', () => { throw err(500); }));
  const plan = ps.map((provider) => ({ provider, modelId: 'm' }));
  await assert.rejects(generateWithFallback(plan, 's', [], 'hi', null, { maxAttempts: 3 }), /batas 3 percobaan/);
  assert.deepEqual(ps.map((p) => p.calls), [1, 1, 1, 0, 0]);
});

test('router: timeout yang dipotong sisa waktu total TIDAK menghukum provider', async () => {
  const h = createHealth({ log: silent });
  const slow = fake('slow', 'groq', () => new Promise(() => {}));
  await assert.rejects(generateWithFallback([{ provider: slow, modelId: 'm' }], 's', [], 'hi', null,
    { health: h, attemptTimeoutMs: 1000, totalTimeoutMs: 1000 }));
  assert.equal(h.snapshot()[0]?.state, 'degraded', 'timeout penuh dihitung 1x, belum cooldown (ambang 2)');
  const h2 = createHealth({ log: silent });
  const quick = fake('q', 'groq', () => { throw err(500); });
  await assert.rejects(generateWithFallback([{ provider: quick, modelId: 'm' }], 's', [], 'hi', null, { health: h2, totalTimeoutMs: 1000, attemptTimeoutMs: 500 }));
});

test('ask: semua provider cooldown -> pesan pemulihan dan kuota kembali (tidak ada panggilan)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-h-'));
  const storage = initStorage({ dbPath: path.join(dir, 'h.sqlite'), log: silent });
  const t = Date.UTC(2026, 11, 30, 12);
  const env = { PUBLIC_USER_RPM: '100', PUBLIC_USER_DAILY_LIMIT: '1' };
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch: createKillSwitch({ storage }), ownerGuildId: 'HOME', env, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: 'HOME', env, now: () => t, log: silent });
  const provider = fake('groq-1', 'groq', () => { throw err(429); });
  const health = createHealth({ log: silent });
  const ask = createAsk({ providers: [provider], policy, usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', health, log: silent });
  const go = async () => {
    const prep = ask.prepare({ guildId: '100000000000000001', userId: 'U1', channelId: 'C', entry: 'prefix' });
    return prep.ok ? ask.run(prep.ticket, { userMessage: 'hai' }) : prep;
  };
  const first = await go();
  assert.equal(first.ok, false);
  const calls = provider.calls;
  assert.ok(calls >= 1);
  const second = await go();
  assert.match(second.message, /pemulihan/);
  assert.equal(provider.calls, calls, 'tidak ada panggilan baru saat cooldown');
  assert.equal(storage.usage.count('2026-12-30', 'user', 'U1'), 0, 'kuota user tidak terpakai');
});
