'use strict';
/* /system: owner-only, konfirmasi dua langkah untuk global shutdown & resume, tombol sekali pakai dan kedaluwarsa. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const silent = { log() {}, warn() {}, error() {} };
const P = { Ephemeral: 64 };

// Stub discord.js: builder yang mencatat setter (CustomId, Label, dst.) agar tombol bisa dibaca dari balasan.
function Rec() {
  const d = { children: [] };
  const p = new Proxy({}, {
    get(_t, k) {
      if (k === 'data') return d;
      if (k === 'addComponents') return (...c) => { d.children.push(...c); return p; };
      if (k === 'addStringOption' || k === 'addSubcommand') return () => p;
      const m = /^set(\w+)$/.exec(String(k));
      if (m) return (v) => { d[m[1]] = v; return p; };
      if (k === 'toJSON') return () => d;
      return () => p;
    },
  });
  return p;
}
const orig = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'discord.js') return {
    SlashCommandBuilder: Rec, ActionRowBuilder: Rec, ButtonBuilder: Rec,
    ButtonStyle: { Danger: 4, Secondary: 2 }, MessageFlags: P,
  };
  return orig.call(this, request, ...rest);
};
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createTrusted } = require('../src/ai/trusted');
const { createUsage } = require('../src/ai/usage');
const { createSystem, buildSystemCommandList } = require('../src/discord/system');
Module._load = orig;

const OWNER = 'OWNER1';
function setup({ nullStorage = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-sys-'));
  const storage = nullStorage ? null : initStorage({ dbPath: path.join(dir, 's.sqlite'), log: silent });
  const killSwitch = createKillSwitch({ storage });
  let t = 1_000_000;
  const usage = storage ? createUsage({ storage, ownerGuildId: 'HOME', now: () => 1_000_000, log: silent }) : null;
  const trusted = createTrusted({ storage });
  const sys = createSystem({ killSwitch, ownerId: OWNER, usage, trusted, log: silent, now: () => t, confirmTtlMs: 60_000 });
  return { storage, killSwitch, usage, trusted, sys, tick: (ms) => { t += ms; } };
}

function cmd({ userId = OWNER, sub, str = {} }) {
  const i = {
    user: { id: userId }, commandName: 'system', replies: [], replied: false, deferred: false,
    isChatInputCommand: () => true, isButton: () => false,
    options: { getSubcommand: () => sub, getString: (n) => str[n] ?? null, getUser: () => str.user ?? null },
    reply: async (m) => { i.replies.push(m); i.replied = true; },
  };
  return i;
}
function click({ userId = OWNER, customId }) {
  const i = {
    user: { id: userId }, customId, updates: [], replies: [],
    isChatInputCommand: () => false, isButton: () => true,
    update: async (m) => { i.updates.push(m); },
    reply: async (m) => { i.replies.push(m); },
  };
  return i;
}
const tokenOf = (replyMsg, which) => {
  const row = replyMsg.components[0];
  const btn = row.data.children.find((b) => b.data.CustomId.startsWith(`sys:${which}:`));
  return btn.data.CustomId;
};

test('/system: non-owner ditolak (termasuk admin), mode tidak berubah', async () => {
  const s = setup();
  const i = cmd({ userId: 'ADMIN', sub: 'pause' });
  await s.sys.handle(i);
  assert.match(i.replies[0].content, /khusus untuk owner bot/);
  assert.equal(s.killSwitch.getMode(), 'normal');
});

test('/system pause dan public-shutdown langsung berlaku dan tercatat', async () => {
  const s = setup();
  await s.sys.handle(cmd({ sub: 'pause' }));
  assert.equal(s.killSwitch.getMode(), 'pause');
  await s.sys.handle(cmd({ sub: 'public-shutdown' }));
  assert.equal(s.killSwitch.getMode(), 'public_shutdown');
  const logs = s.storage.audit.list({ guildId: '_system', action: 'ai_mode' });
  assert.equal(logs.length, 2);
});

test('global shutdown: butuh konfirmasi; batal tidak mengubah apa pun', async () => {
  const s = setup();
  const i = cmd({ sub: 'shutdown', str: { reason: 'tes' } });
  await s.sys.handle(i);
  assert.equal(s.killSwitch.getMode(), 'normal', 'belum berubah sebelum konfirmasi');
  await s.sys.handle(click({ customId: tokenOf(i.replies[0], 'cancel') }));
  assert.equal(s.killSwitch.getMode(), 'normal');
});

test('global shutdown: konfirmasi oleh owner berlaku; tombol hanya sekali pakai', async () => {
  const s = setup();
  const i = cmd({ sub: 'shutdown' });
  await s.sys.handle(i);
  const confirmId = tokenOf(i.replies[0], 'confirm');
  const first = click({ customId: confirmId });
  await s.sys.handle(first);
  assert.equal(s.killSwitch.getMode(), 'global_shutdown');
  assert.match(first.updates[0].content, /global shutdown|Global shutdown/);
  const again = click({ customId: confirmId });
  await s.sys.handle(again);
  assert.match(again.updates[0].content, /kedaluwarsa atau sudah dipakai/);
});

test('konfirmasi: klik non-owner ditolak dan TIDAK menghabiskan token', async () => {
  const s = setup();
  const i = cmd({ sub: 'shutdown' });
  await s.sys.handle(i);
  const id = tokenOf(i.replies[0], 'confirm');
  await s.sys.handle(click({ userId: 'ADMIN', customId: id }));
  assert.equal(s.killSwitch.getMode(), 'normal');
  await s.sys.handle(click({ customId: id }));
  assert.equal(s.killSwitch.getMode(), 'global_shutdown');
});

test('konfirmasi kedaluwarsa setelah 60 detik: tidak ada perubahan', async () => {
  const s = setup();
  const i = cmd({ sub: 'shutdown' });
  await s.sys.handle(i);
  const id = tokenOf(i.replies[0], 'confirm');
  s.tick(60_001);
  const late = click({ customId: id });
  await s.sys.handle(late);
  assert.match(late.updates[0].content, /kedaluwarsa/);
  assert.equal(s.killSwitch.getMode(), 'normal');
});

test('resume dari global shutdown juga butuh konfirmasi', async () => {
  const s = setup();
  s.killSwitch.setMode('global_shutdown', { actorId: OWNER });
  const i = cmd({ sub: 'resume' });
  await s.sys.handle(i);
  assert.equal(s.killSwitch.getMode(), 'global_shutdown');
  await s.sys.handle(click({ customId: tokenOf(i.replies[0], 'confirm') }));
  assert.equal(s.killSwitch.getMode(), 'normal');
});

test('provider-disable / enable: langsung, dan status menampilkannya', async () => {
  const s = setup();
  await s.sys.handle(cmd({ sub: 'provider-disable', str: { provider: 'groq' } }));
  assert.deepEqual(s.killSwitch.getDisabledProviders(), ['groq']);
  const st = cmd({ sub: 'status' });
  await s.sys.handle(st);
  assert.match(st.replies[0].content, /Provider nonaktif: groq/);
  await s.sys.handle(cmd({ sub: 'provider-enable', str: { provider: 'groq' } }));
  assert.deepEqual(s.killSwitch.getDisabledProviders(), []);
});

test('database tidak tersedia: perubahan ditolak jujur, tidak ada state yang berubah', async () => {
  const s = setup({ nullStorage: true });
  const i = cmd({ sub: 'pause' });
  await s.sys.handle(i);
  assert.match(i.replies[0].content, /Gagal mengubah status AI.*Tidak ada perubahan/);
  const st = cmd({ sub: 'status' });
  await s.sys.handle(st);
  assert.match(st.replies[0].content, /Gagal mengubah status AI/);
});

test('tombol milik modul lain tidak ditangani modul ini', async () => {
  const s = setup();
  const i = click({ customId: 'verify:start' });
  assert.equal(await s.sys.handle(i), false);
});

test('definisi command /system ada dan hanya satu command utama', () => {
  const list = buildSystemCommandList();
  assert.equal(list.length, 1);
  assert.equal(list[0].Name, 'system');
});

test('/system usage menampilkan permintaan global dan ringkasan status', async () => {
  const s = setup();
  const r = s.usage.reserve({ guildId: 'G1', userId: 'U1', entry: 'prefix', guildTier: 'public', userTier: 'member' });
  s.usage.settle(r, { dispatched: true, success: true, provider: 'groq-1', model: 'm', attempts: 1 });
  const i = cmd({ sub: 'usage' });
  await s.sys.handle(i);
  assert.match(i.replies[0].content, /Permintaan global: 1\/300/);
  assert.match(i.replies[0].content, /Berhasil: 1/);
  assert.match(i.replies[0].content, /G1 \(1\)/);
});

test('/system trusted-add / trusted-list / trusted-remove: hanya owner, bot ditolak, tercatat', async () => {
  const s = setup();
  const nonOwner = cmd({ userId: 'ADMIN', sub: 'trusted-add', str: { user: { id: 'T1', bot: false } } });
  await s.sys.handle(nonOwner);
  assert.match(nonOwner.replies[0].content, /khusus untuk owner bot/);
  assert.equal(s.trusted.has('T1'), false);
  const bot = cmd({ sub: 'trusted-add', str: { user: { id: 'B1', bot: true } } });
  await s.sys.handle(bot);
  assert.match(bot.replies[0].content, /Bot tidak bisa/);
  const add = cmd({ sub: 'trusted-add', str: { user: { id: 'T1', bot: false } } });
  await s.sys.handle(add);
  assert.equal(s.trusted.has('T1'), true);
  assert.deepEqual(add.replies[0].allowedMentions, { parse: [] });
  const list = cmd({ sub: 'trusted-list' });
  await s.sys.handle(list);
  assert.match(list.replies[0].content, /T1/);
  const rm = cmd({ sub: 'trusted-remove', str: { user: { id: 'T1', bot: false } } });
  await s.sys.handle(rm);
  assert.equal(s.trusted.has('T1'), false);
});

test('/system status menampilkan kesehatan provider; health-reset menghapus cooldown', async () => {
  const { createHealth } = require('../src/ai/health');
  const health = createHealth({ log: silent });
  const s = setup();
  const sys = createSystem({ killSwitch: s.killSwitch, ownerId: OWNER, usage: s.usage, trusted: s.trusted, health, log: silent });
  health.recordFailure('groq-1', 'm', Object.assign(new Error('x'), { status: 429 }));
  const st = cmd({ sub: 'status' });
  await sys.handle(st);
  assert.match(st.replies[0].content, /groq-1: cooldown \d+ dtk \(rate_limit\)/);
  const nonOwner = cmd({ userId: 'ADMIN', sub: 'health-reset' });
  await sys.handle(nonOwner);
  assert.equal(health.snapshot().length, 1);
  const rs = cmd({ sub: 'health-reset' });
  await sys.handle(rs);
  assert.match(rs.replies[0].content, /1 entri/);
  assert.equal(health.snapshot().length, 0);
});
