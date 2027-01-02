'use strict';
/* Tahap B: kill switch persisten, policy (tier + batas), gerbang router, fail-closed, dan jalur pesan. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy, MESSAGES } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');
const { generateWithFallback } = require('../src/ai/router');
const { registerMessageHandler } = require('../src/discord/messages');

const silent = { log() {}, warn() {}, error() {} };
const OWNER = 'OWNER1';
const OG = 'OWNERGUILD';
const PUBLIC_G = 'PUBLICGUILD';

function setup(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-ks-'));
  const dbPath = path.join(dir, 'k.sqlite');
  const storage = initStorage({ dbPath, log: silent });
  const killSwitch = createKillSwitch({ storage });
  let t = 1_000_000;
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch, ownerGuildId: OG, env, now: () => t });
  return { dir, dbPath, storage, killSwitch, policy, tick: (ms) => { t += ms; } };
}

test('mode default normal; mode bertahan setelah database dibuka ulang (restart tidak mengaktifkan AI)', () => {
  const s = setup();
  assert.equal(s.killSwitch.getMode(), 'normal');
  s.killSwitch.setMode('pause', { actorId: OWNER, reason: 'tes' });
  s.storage.close();
  const again = initStorage({ dbPath: s.dbPath, log: silent });
  assert.equal(createKillSwitch({ storage: again }).getMode(), 'pause');
  const audit = again.audit.list({ guildId: '_system', action: 'ai_mode' });
  assert.equal(audit[0].actor_id ?? audit[0].actorId, OWNER);
  again.close();
});

test('pause memblokir semua tier termasuk owner; global shutdown juga memblokir owner', () => {
  const s = setup();
  s.killSwitch.setMode('pause', { actorId: OWNER });
  assert.equal(s.policy.evaluate({ guildId: OG, userId: OWNER, isOwner: true }).message, MESSAGES.pause);
  s.killSwitch.setMode('global_shutdown', { actorId: OWNER });
  assert.equal(s.policy.evaluate({ guildId: OG, userId: OWNER, isOwner: true }).message, MESSAGES.globalShutdown);
  assert.equal(s.policy.evaluate({ guildId: PUBLIC_G, userId: 'U1' }).allowed, false);
});

test('public shutdown: server publik diblokir, owner guild dan authorized tetap jalan', () => {
  const s = setup();
  s.storage.guilds.setStatus('100000000000000001', 'authorized', { actorId: OWNER });
  s.killSwitch.setMode('public_shutdown', { actorId: OWNER });
  assert.equal(s.policy.evaluate({ guildId: PUBLIC_G, userId: 'U1' }).message, MESSAGES.publicShutdown);
  assert.equal(s.policy.evaluate({ guildId: OG, userId: 'U1' }).allowed, true);
  assert.equal(s.policy.evaluate({ guildId: '100000000000000001', userId: 'U1' }).allowed, true);
});

test('DM tidak mendapat AI (tidak ada tier untuk dibatasi)', () => {
  const s = setup();
  assert.equal(s.policy.evaluate({ guildId: null, userId: 'U1' }).message, MESSAGES.dm);
});

test('fail-closed: database tidak ada, atau nilai mode rusak -> AI ditolak dan gerbang melempar AI_BLOCKED', () => {
  const none = createPolicy({ requireConsent: false,  storage: null, killSwitch: createKillSwitch({ storage: null }), ownerGuildId: OG });
  assert.equal(none.evaluate({ guildId: OG, userId: 'U1' }).message, MESSAGES.db);
  const s = setup();
  s.storage.settings.set('_system', 'ai.mode', 'ngawur');
  assert.equal(s.policy.evaluate({ guildId: OG, userId: 'U1' }).allowed, false);
  const decision = { allowed: true, guildTier: 'owner', disabledProviders: [] };
  assert.throws(() => s.policy.gate(decision)({ provider: { type: 'groq' } }), (e) => e.code === 'AI_BLOCKED');
});

test('batas per menit: member 2/menit, owner 60; permintaan yang ditolak tidak dihitung', () => {
  const s = setup({ PUBLIC_USER_RPM: '2', OWNER_USER_RPM: '3' });
  assert.equal(s.policy.evaluate({ guildId: OG, userId: 'U1' }).allowed, true);
  assert.equal(s.policy.evaluate({ guildId: OG, userId: 'U1' }).allowed, true);
  assert.match(s.policy.evaluate({ guildId: OG, userId: 'U1' }).message, /maks 2x/);
  assert.equal(s.policy.evaluate({ guildId: OG, userId: 'U2' }).allowed, true, 'batas per pengguna');
  s.tick(60_001);
  assert.equal(s.policy.evaluate({ guildId: OG, userId: 'U1' }).allowed, true, 'jendela baru');
  for (let k = 0; k < 3; k++) s.policy.evaluate({ guildId: OG, userId: OWNER, isOwner: true });
  assert.equal(s.policy.evaluate({ guildId: OG, userId: OWNER, isOwner: true }).allowed, false, 'owner juga punya batas (3)');
});

test('provider nonaktif: dilewati gerbang dan tercatat di audit', () => {
  const s = setup();
  s.killSwitch.setProviderEnabled('gemini', false, { actorId: OWNER });
  const d = s.policy.evaluate({ guildId: OG, userId: 'U1' });
  assert.deepEqual(d.disabledProviders, ['gemini']);
  assert.equal(s.policy.gate(d)({ provider: { type: 'gemini' } }), false);
  assert.equal(s.policy.gate(d)({ provider: { type: 'groq' } }), true);
  s.killSwitch.setProviderEnabled('gemini', true, { actorId: OWNER });
  assert.deepEqual(s.killSwitch.getDisabledProviders(), []);
});

function fakeProvider(id, type, impl) {
  const provider = { id, type, calls: 0 };
  provider.generateReply = async () => { provider.calls++; return impl(); };
  return provider;
}

test('router: gerbang melempar menghentikan rantai (provider berikutnya tidak dipanggil)', async () => {
  const s = setup();
  const decision = s.policy.evaluate({ guildId: OG, userId: 'U1' });
  const a = fakeProvider('a', 'groq', () => { throw Object.assign(new Error('boom'), { status: 500 }); });
  const b = fakeProvider('b', 'groq', () => 'ok');
  const plan = [{ provider: a, modelId: 'm1' }, { provider: b, modelId: 'm2' }];
  const beforeAttempt = (x) => {
    if (a.calls === 1) s.killSwitch.setMode('pause', { actorId: OWNER }); // pause di tengah rantai
    return s.policy.gate(decision)(x);
  };
  await assert.rejects(
    generateWithFallback(plan, 'sys', [], 'hi', null, { beforeAttempt }),
    (e) => e.code === 'AI_BLOCKED',
  );
  assert.equal(a.calls, 1);
  assert.equal(b.calls, 0);
});

test('router: entri yang dinonaktifkan dilewati, provider lain menjawab', async () => {
  const s = setup();
  s.killSwitch.setProviderEnabled('gemini', false, { actorId: OWNER });
  const decision = s.policy.evaluate({ guildId: OG, userId: 'U1' });
  const g = fakeProvider('g', 'gemini', () => 'dari gemini');
  const q = fakeProvider('q', 'groq', () => 'dari groq');
  const res = await generateWithFallback([{ provider: g, modelId: 'x' }, { provider: q, modelId: 'y' }],
    'sys', [], 'hi', null, { beforeAttempt: s.policy.gate(decision) });
  assert.equal(res.providerId, 'q');
  assert.equal(g.calls, 0);
});

test('jalur pesan: pause -> pesan jelas, provider tidak dipanggil; mode normal -> dijawab; DM ditolak', async () => {
  const s = setup();
  const provider = fakeProvider('groq-1', 'groq', () => 'halo dari AI');
  const handlers = [];
  const client = { user: { id: 'BOT' }, on: (ev, fn) => handlers.push(fn) };
  const usage = createUsage({ storage: s.storage, ownerGuildId: OG, log: silent });
  registerMessageHandler(client, [provider], { prefix: '!tanya', systemPrompt: 'x', wordFilter: null, policy: s.policy, usage });
  const handler = handlers[0];
  const send = async (over) => {
    const replies = [];
    const msg = {
      author: { id: 'U1', bot: false }, content: '!tanya halo', guildId: OG, mentions: { has: () => false },
      channel: { id: 'C1', sendTyping: async () => {} },
      reply: async (t) => { replies.push(t); },
      ...over,
    };
    await handler(msg);
    return replies;
  };
  s.killSwitch.setMode('pause', { actorId: OWNER });
  assert.deepEqual(await send({}), [MESSAGES.pause]);
  assert.equal(provider.calls, 0);
  s.killSwitch.setMode('normal', { actorId: OWNER });
  assert.deepEqual(await send({}), ['halo dari AI']);
  assert.equal(provider.calls, 1);
  assert.deepEqual(await send({ guildId: null }), [MESSAGES.dm]);
});
