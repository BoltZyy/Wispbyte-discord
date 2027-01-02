'use strict';
/* Tahap I: gerbang peluncuran yang bisa diuji di sandbox: anggaran percobaan global (fallback ikut terhitung). */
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

const silent = { log() {}, warn() {}, error() {} };
const G = '100000000000000001';

function world(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-launch-'));
  const storage = initStorage({ dbPath: path.join(dir, 'l.sqlite'), log: silent });
  storage.guilds.setStatus(G, 'authorized', { actorId: 'OWN' });
  const t = Date.UTC(2026, 11, 30, 12);
  const e = { PUBLIC_USER_RPM: '100', ...env };
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch: createKillSwitch({ storage }), ownerGuildId: 'HOME', env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: 'HOME', env: e, now: () => t, log: silent });
  const calls = [];
  const mk = (id, type, fail) => ({ id, type, generateReply: async (s, h, m, modelId) => { calls.push(id); if (fail) throw Object.assign(new Error('x'), { status: 500 }); return 'ok'; } });
  const providers = [mk('a', 'groq', true), mk('b', 'groq', true), mk('c', 'groq', true)];
  const ask = createAsk({ providers, policy, usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', health: null, log: silent });
  const go = async () => {
    const prep = ask.prepare({ guildId: G, userId: 'U1', channelId: 'C', entry: 'prefix', userMessage: 'halo' });
    if (!prep.ok) return prep;
    return ask.run(prep.ticket, { userMessage: 'halo' });
  };
  return { storage, usage, calls, go };
}

test('anggaran percobaan: fallback ikut terhitung; habis = provider berhenti walau kuota permintaan masih ada', async () => {
  const w = world({ GLOBAL_DAILY_ATTEMPT_LIMIT: '4', PUBLIC_USER_DAILY_LIMIT: '100', PUBLIC_GUILD_DAILY_LIMIT: '100' });
  await w.go(); // semua percobaan gagal: setiap model di rencana dicoba (fallback) dan ikut terhitung
  assert.equal(w.usage.today().attemptBudget.used, w.calls.length, 'setiap panggilan provider = 1 percobaan tercatat');
  assert.equal(w.usage.today().attemptBudget.used, 4, 'berhenti tepat di batas 4');
  const before = w.calls.length;
  const second = await w.go();
  assert.equal(second.ok, false);
  assert.match(second.message, /Anggaran percobaan AI harian/);
  assert.equal(w.calls.length, before, 'tidak ada panggilan provider setelah anggaran habis');
  assert.equal(w.usage.today().attemptBudget.used, 4);
  const third = await w.go();
  assert.match(third.message, /Anggaran percobaan/);
  assert.equal(w.calls.length, before);
});

test('anggaran percobaan: provider yang dinonaktifkan dilewati TANPA memakan anggaran', async () => {
  const w = world({ GLOBAL_DAILY_ATTEMPT_LIMIT: '100' });
  createKillSwitch({ storage: w.storage }).setProviderEnabled('groq', false, { actorId: 'OWN' });
  await w.go();
  assert.equal(w.usage.today().attemptBudget.used, 0);
  assert.equal(w.calls.length, 0);
});

test('anggaran percobaan: database gagal -> percobaan ditolak (fail-closed)', () => {
  const w = world({ GLOBAL_DAILY_ATTEMPT_LIMIT: '100' });
  w.storage.close();
  assert.equal(w.usage.takeAttempt(), false);
});

test('PUBLIC_ACCESS=0: server tanpa otorisasi diam; authorized dan server utama tetap dilayani', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-pa-'));
  const storage = initStorage({ dbPath: path.join(dir, 'pa.sqlite'), log: silent });
  storage.guilds.setStatus(G, 'authorized', { actorId: 'OWN' });
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch: createKillSwitch({ storage }), ownerGuildId: 'HOME', env: { PUBLIC_ACCESS: '0', PUBLIC_USER_RPM: '100' }, now: () => Date.UTC(2026, 11, 30) });
  assert.equal(policy.publicAccess, false);
  const pub = policy.evaluate({ guildId: '100000000000000009', userId: 'U1' });
  assert.equal(pub.allowed, false);
  assert.equal(pub.silent, true);
  assert.equal(policy.evaluate({ guildId: G, userId: 'U1' }).allowed, true);
  assert.equal(policy.evaluate({ guildId: 'HOME', userId: 'U1' }).allowed, true);
  storage.close();
});
