'use strict';
/* Tahap D: /guild owner-only, otorisasi/cabut/nonaktifkan, kuota per server, dan efeknya pada kebijakan & kuota. */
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
const G2 = '100000000000000002';

// Stub discord.js: hanya builder yang dipakai modul ini (tanpa perlu paket asli di tes).
const orig = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'discord.js') {
    const B = () => { const p = new Proxy({}, { get: (_t, k) => (k === 'toJSON' ? () => ({ Name: 'guild' }) : () => p) }); return p; };
    return { SlashCommandBuilder: B, ActionRowBuilder: B, ButtonBuilder: B, ButtonStyle: {}, MessageFlags: { Ephemeral: 64 } };
  }
  return orig.call(this, request, ...rest);
};
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy, MESSAGES } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');
const { createTrusted } = require('../src/ai/trusted');
const { createGuildAdmin } = require('../src/discord/guild');
Module._load = orig;

function setup(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-g-'));
  const storage = initStorage({ dbPath: path.join(dir, 'g.sqlite'), log: silent });
  let t = Date.UTC(2026, 11, 30, 12);
  const e = { PUBLIC_USER_RPM: '100', ...env };
  const killSwitch = createKillSwitch({ storage });
  const trusted = createTrusted({ storage });
  const policy = createPolicy({ requireConsent: false,  storage, killSwitch, trusted, ownerGuildId: HOME, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: HOME, env: e, now: () => t, log: silent });
  const admin = createGuildAdmin({ storage, ownerId: OWNER, ownerGuildId: HOME, log: silent, now: () => t });
  return { storage, policy, usage, admin, trusted, tick: (ms) => { t += ms; } };
}

function cmd({ userId = OWNER, sub, str = {}, int = {} }) {
  const i = {
    user: { id: userId }, commandName: 'guild', replies: [], replied: false, deferred: false,
    isChatInputCommand: () => true, isButton: () => false,
    options: { getSubcommand: () => sub, getString: (n) => str[n] ?? null, getInteger: (n) => int[n] ?? null },
    reply: async (m) => { i.replies.push(m); i.replied = true; },
  };
  return i;
}
const text = (i) => i.replies[0].content;
const ctx = (guildId, userId = 'U1', over = {}) => ({ guildId, userId, entry: 'prefix', ...over });

test('/guild: hanya owner; ManageGuild / admin lain ditolak tanpa mengubah apa pun', async () => {
  const s = setup();
  const i = cmd({ userId: 'ADMIN', sub: 'authorize', str: { guild_id: G } });
  await s.admin.handle(i);
  assert.match(text(i), /khusus untuk owner bot/);
  assert.equal(s.storage.guilds.get(G), null);
});

test('authorize: server berstatus authorized, kuota default 50, tercatat di audit per server', async () => {
  const s = setup();
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G, note: 'komunitas tes' } }));
  assert.equal(s.storage.guilds.get(G).status, 'authorized');
  assert.equal(s.policy.evaluate(ctx(G)).guildTier, 'authorized');
  assert.match(s.storage.audit.list({ guildId: G })[0].action, /guild_authorized/);
});

test('kuota server authorized: default 50, lalu configure; 0 = kembali default', async () => {
  const s = setup();
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G } }));
  await s.admin.handle(cmd({ sub: 'configure', str: { guild_id: G }, int: { daily_limit: 2 } }));
  const a = (u) => s.usage.reserve({ guildId: G, userId: u, entry: 'prefix', guildTier: 'authorized', userTier: 'member' });
  assert.equal(a('U1').ok, true);
  assert.equal(a('U2').ok, true);
  assert.equal(a('U3').reason, 'guild');
  await s.admin.handle(cmd({ sub: 'configure', str: { guild_id: G }, int: { daily_limit: 0 } }));
  assert.equal(s.storage.guilds.get(G).dailyLimit, null);
});

test('configure ditolak untuk server yang belum authorized', async () => {
  const s = setup();
  const i = cmd({ sub: 'configure', str: { guild_id: G }, int: { daily_limit: 5 } });
  await s.admin.handle(i);
  assert.match(text(i), /belum diotorisasi/);
  assert.equal(s.storage.guilds.get(G), null);
});

test('revoke: kembali ke public; disable: AI diam, termasuk untuk Trusted', async () => {
  const s = setup();
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G } }));
  await s.admin.handle(cmd({ sub: 'revoke', str: { guild_id: G } }));
  assert.equal(s.policy.evaluate(ctx(G)).guildTier, 'public');
  await s.admin.handle(cmd({ sub: 'disable', str: { guild_id: G } }));
  s.trusted.add('TR1', { actorId: OWNER });
  const d = s.policy.evaluate(ctx(G, 'TR1', { userTier: 'trusted' }));
  assert.equal(d.allowed, false);
  assert.equal(d.silent, true, 'server disabled diam, tidak membalas');
  assert.equal(d.message, null);
});

test('server utama tidak bisa diotorisasi/dinonaktifkan lewat /guild (tier dari env)', async () => {
  const s = setup();
  const i = cmd({ sub: 'disable', str: { guild_id: HOME } });
  await s.admin.handle(i);
  assert.match(text(i), /server utama/);
  assert.equal(s.storage.guilds.get(HOME), null);
  assert.equal(s.policy.evaluate(ctx(HOME)).guildTier, 'owner');
});

test('ID tidak valid ditolak; info menampilkan tier, kuota, dan pemakaian hari ini', async () => {
  const s = setup();
  const bad = cmd({ sub: 'authorize', str: { guild_id: 'abc' } });
  await s.admin.handle(bad);
  assert.match(text(bad), /ID server tidak valid/);
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G, note: 'x' } }));
  s.usage.reserve({ guildId: G, userId: 'U1', entry: 'prefix', guildTier: 'authorized', userTier: 'member' });
  const info = cmd({ sub: 'info', str: { guild_id: G } });
  await s.admin.handle(info);
  assert.match(text(info), /Tier: authorized/);
  assert.match(text(info), /50\/hari \(default\)/);
  assert.match(text(info), /Dipakai hari ini \(UTC\): 1/);
});

test('list: menampilkan catatan terbaru; balasan tidak mem-ping siapa pun', async () => {
  const s = setup();
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G } }));
  await s.admin.handle(cmd({ sub: 'disable', str: { guild_id: G2 } }));
  const i = cmd({ sub: 'list' });
  await s.admin.handle(i);
  assert.match(text(i), /G|100000000000000001/);
  assert.match(text(i), /100000000000000002/);
  assert.deepEqual(i.replies[0].allowedMentions, { parse: [] });
});

test('database tidak tersedia: perintah jujur gagal, tidak ada perubahan', async () => {
  const admin = createGuildAdmin({ storage: null, ownerId: OWNER, ownerGuildId: HOME, log: silent });
  const i = cmd({ sub: 'authorize', str: { guild_id: G } });
  await admin.handle(i);
  assert.match(text(i), /Database tidak tersedia/);
});

test('restart: status otorisasi tetap berlaku setelah database dibuka ulang', async () => {
  const s = setup();
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G } }));
  const dbPath = s.storage.db.path;
  s.storage.close();
  const again = initStorage({ dbPath, log: silent });
  assert.equal(again.guilds.get(G).status, 'authorized');
  again.close();
});

test('policy & kill switch: public_shutdown tetap mematikan server public tetapi tidak server authorized', async () => {
  const s = setup();
  await s.admin.handle(cmd({ sub: 'authorize', str: { guild_id: G } }));
  createKillSwitch({ storage: s.storage }).setMode('public_shutdown', { actorId: OWNER });
  assert.equal(s.policy.evaluate(ctx(G)).allowed, true);
  assert.equal(s.policy.evaluate(ctx(G2)).message, MESSAGES.publicShutdown);
});
