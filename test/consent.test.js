'use strict';
/* Persetujuan ketentuan (consent): gerbang AI untuk semua tier, penarikan, versi, usia, dan penghapusan data. */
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
const DAY = '2027-01-02';

const orig = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'discord.js') {
    // Harus fungsi biasa (bukan arrow) karena kode memanggilnya dengan `new`.
    function B() { const d = { children: [] }; const p = new Proxy({}, { get(_t, k) {
      if (k === 'data') return d; if (k === 'addComponents') return (...c) => { d.children.push(...c); return p; };
      const m = /^set(\w+)$/.exec(String(k)); if (m) return (v) => { d[m[1]] = v; return p; };
      return () => p; } }); return p; }
    return { SlashCommandBuilder: B, ActionRowBuilder: B, ButtonBuilder: B, EmbedBuilder: B, ButtonStyle: { Danger: 4, Secondary: 2, Success: 3 }, MessageFlags: { Ephemeral: 64 } };
  }
  return orig.call(this, request, ...rest);
};
const { initStorage } = require('../src/storage');
const { createKillSwitch } = require('../src/ai/killSwitch');
const { createPolicy, MESSAGES } = require('../src/ai/policy');
const { createUsage } = require('../src/ai/usage');
const { createTrusted } = require('../src/ai/trusted');
const { createAsk } = require('../src/ai/ask');
const { createConsent } = require('../src/discord/consent');
const { conversations: sharedConversations } = require('../src/core/conversations');
const { TERMS_VERSION, PRIVACY_VERSION } = require('../src/core/legal');
Module._load = orig;

function world(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-cns-'));
  const storage = initStorage({ dbPath: path.join(dir, 'c.sqlite'), log: silent });
  storage.guilds.setStatus(G, 'authorized', { actorId: OWNER });
  let t = Date.UTC(2027, 0, 2, 12);
  const e = { PUBLIC_USER_RPM: '100', ...env };
  const killSwitch = createKillSwitch({ storage });
  const trusted = createTrusted({ storage });
  const policy = createPolicy({ storage, killSwitch, trusted, ownerGuildId: HOME, env: e, now: () => t });
  const usage = createUsage({ storage, ownerGuildId: HOME, env: e, now: () => t, log: silent });
  const conversations = sharedConversations; // instance bersama; tiap tes memakai ID unik
  const consent = createConsent({ storage, usage, conversations, trusted, repoUrl: 'https://github.com/example/ovelia', log: silent, now: () => t });
  const calls = [];
  const provider = { id: 'groq-1', type: 'groq', generateReply: async () => { calls.push(1); return 'jawaban'; } };
  const ask = createAsk({ providers: [provider], policy, usage, modelConfig: { activeProviderType: null, activeModelId: null }, systemPrompt: 'x', log: silent, conv: conversations });
  const aiPrepare = (userId, over = {}) => ask.prepare({ guildId: G, userId, isOwner: userId === OWNER, channelId: 'C1', entry: 'prefix', userMessage: 'halo', ...over });
  return { storage, policy, usage, trusted, consent, conversations, ask, calls, aiPrepare, tick: (ms) => { t += ms; } };
}
const button = (userId, customId) => {
  const i = { user: { id: userId }, customId, updates: [], replies: [], isButton: () => true, isChatInputCommand: () => false,
    update: async (m) => { i.updates.push(m); }, reply: async (m) => { i.replies.push(m); } };
  return i;
};
const slash = (userId, commandName) => {
  const i = { user: { id: userId }, commandName, replies: [], deferred: false, replied: false, isButton: () => false,
    isChatInputCommand: () => true, reply: async (m) => { i.replies.push(m); i.replied = true; } };
  return i;
};
const acceptId = `cns:accept:${TERMS_VERSION}:${PRIVACY_VERSION}`;

test('belum setuju: AI ditolak dengan pesan /terms, provider tidak dipanggil, tidak ada reservasi', async () => {
  const w = world();
  const p = w.aiPrepare('U1');
  assert.equal(p.ok, false);
  assert.equal(p.message, MESSAGES.consent);
  assert.equal(w.storage.usage.count(DAY, 'global', 'all'), 0);
  assert.equal(w.calls.length, 0);
});

test('pengguna lama tanpa catatan juga diminta setuju saat pertama memakai AI (tanpa pengecualian)', () => {
  const w = world();
  assert.equal(w.policy.consentStatus('LAMA1'), 'none');
  assert.equal(w.aiPrepare('LAMA1').ok, false);
});

test('tombol setuju dengan versi saat ini: AI aktif; consent hanya untuk pengguna yang menekan', async () => {
  const w = world();
  const i = button('U1', acceptId);
  assert.equal(await w.consent.handle(i), true);
  assert.match(i.updates[0].content, /Terima kasih/);
  assert.equal(w.policy.consentStatus('U1'), 'ok');
  assert.equal(w.policy.consentStatus('U2'), 'none', 'tidak ikut menyetujui untuk orang lain');
  const p = w.aiPrepare('U1');
  assert.equal(p.ok, true);
  const r = await w.ask.run(p.ticket, { userMessage: 'halo' });
  assert.equal(r.ok, true);
  assert.equal(w.calls.length, 1);
});

test('tombol dengan versi ketentuan lama ditolak dan tidak menyimpan persetujuan', async () => {
  const w = world();
  const i = button('U1', `cns:accept:2026-01-01:${PRIVACY_VERSION}`);
  await w.consent.handle(i);
  assert.match(i.updates[0].content, /berubah/);
  assert.equal(w.storage.consents.get('U1'), null);
});

test('perubahan versi: persetujuan lama tidak berlaku lagi (status outdated, AI ditolak)', async () => {
  const w = world();
  w.storage.consents.accept('U1', { termsVersion: '2026-01-01', privacyVersion: PRIVACY_VERSION, at: 1 });
  assert.equal(w.policy.consentStatus('U1'), 'outdated');
  assert.equal(w.aiPrepare('U1').ok, false);
});

test('tarik persetujuan: AI langsung berhenti, termasuk di tengah rantai fallback', async () => {
  const w = world();
  await w.consent.handle(button('U1', acceptId));
  const p = w.aiPrepare('U1');
  assert.equal(p.ok, true);
  await w.consent.handle(button('U1', 'cns:withdraw'));
  assert.equal(w.policy.consentStatus('U1'), 'withdrawn');
  assert.equal(w.aiPrepare('U1').ok, false, 'permintaan baru ditolak');
  const gate = w.policy.gate(p.ticket.decision);
  assert.throws(() => gate({ provider: { type: 'groq' } }), (e) => e.code === 'AI_BLOCKED', 'percobaan berikutnya diblokir');
});

test('usia 18+ tidak terkonfirmasi: AI ditolak', async () => {
  const w = world();
  w.storage.consents.accept('U1', { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, at: 1 });
  w.storage.db.prepare('UPDATE consents SET age_18_confirmed = 0 WHERE user_id = ?').run('U1');
  assert.equal(w.policy.consentStatus('U1'), 'age');
  assert.equal(w.aiPrepare('U1').ok, false);
});

test('owner dan trusted tetap wajib setuju (tidak ada pengecualian)', () => {
  const w = world();
  w.trusted.add('TR1', { actorId: OWNER });
  assert.equal(w.aiPrepare(OWNER).ok, false);
  assert.equal(w.aiPrepare('TR1').ok, false);
});

test('database gagal: status db, AI ditolak (fail-closed)', () => {
  const w = world();
  w.storage.close();
  assert.equal(w.policy.consentStatus('U1'), 'db');
  assert.equal(w.aiPrepare('U1').ok, false);
});

test('/terms dan /privacy: embed berisi bagian Indonesia, garis pemisah, English, dan tautan dokumen', async () => {
  const w = world();
  const desc = (r) => r.embeds[0].data.Description;
  const t1 = slash('U1', 'terms');
  await w.consent.handle(t1);
  const d1 = desc(t1.replies[0]);
  assert.ok(d1.indexOf('🇮🇩 **Bahasa Indonesia**') < d1.indexOf('━━━━━━━━━━━━━━━━━━━━'), 'Indonesia di atas');
  assert.ok(d1.indexOf('━━━━━━━━━━━━━━━━━━━━') < d1.indexOf('🇬🇧 **English**'), 'English di bawah garis');
  assert.match(d1, /Status: Belum menyetujui\./);
  assert.match(d1, /\[Baca Terms of Use\]\(https:\/\/github\.com\/BoltZyy\/Wispbyte-discord\/blob\/main\/TERMS\.md\)/);
  assert.match(d1, /\[Read the Terms of Use\]\(https:\/\/github\.com\/BoltZyy\/Wispbyte-discord\/blob\/main\/TERMS\.md\)/);
  assert.ok(t1.replies[0].components[0].data.children.some((b) => b.data.CustomId === `cns:accept:${TERMS_VERSION}:${PRIVACY_VERSION}`), 'tombol setuju ada, paling bawah');
  const p1 = slash('U1', 'privacy');
  await w.consent.handle(p1);
  const d2 = desc(p1.replies[0]);
  assert.match(d2, /\[Baca Privacy Policy\]\(https:\/\/github\.com\/BoltZyy\/Wispbyte-discord\/blob\/main\/PRIVACY\.md\)/);
  assert.match(d2, /Data yang tidak ikut dihapus/);
  assert.ok(p1.replies[0].components[0].data.children.some((b) => b.data.CustomId === 'cns:delete-ask'), 'tombol hapus data ada');
  await w.consent.handle(button('U1', acceptId));
  const t2 = slash('U1', 'terms');
  await w.consent.handle(t2);
  assert.match(desc(t2.replies[0]), /Status: Sudah menyetujui/);
  assert.ok(t2.replies[0].components[0].data.children.some((b) => b.data.CustomId === 'cns:withdraw'), 'tombol tarik persetujuan ada');
});

test('hapus data: dua langkah (konfirmasi); menghapus consent, riwayat pemakaian, memori, dan Trusted; log moderasi tetap', async () => {
  const w = world();
  await w.consent.handle(button('U1', acceptId));
  // Dijalankan sebagai member dulu (Trusted tidak memakai kuota server, jadi penghitung server tidak terisi).
  const p = w.aiPrepare('U1');
  assert.equal(p.ok, true);
  const run = await w.ask.run(p.ticket, { userMessage: 'halo' });
  assert.equal(run.ok, true);
  w.trusted.add('U1', { actorId: OWNER });
  assert.ok(w.conversations.get('C1', 'U1').length >= 2, 'riwayat ada di memori sebelum hapus');
  w.storage.usage.add(DAY, 'global', 'all', 0);
  w.storage.audit.log({ guildId: G, action: 'warn', actorId: OWNER, targetId: 'U1', reason: 'tes' });

  const ask = button('U1', 'cns:delete-ask');
  await w.consent.handle(ask);
  assert.ok(w.storage.consents.get('U1'), 'belum terhapus pada langkah pertama');
  assert.ok(ask.updates[0].components.length === 1, 'konfirmasi ditampilkan');

  const yes = button('U1', 'cns:delete-yes');
  await w.consent.handle(yes);
  assert.match(yes.updates[0].content, /sudah dihapus/);
  assert.equal(w.storage.consents.get('U1'), null);
  assert.equal(w.storage.usage.getLedger(1), null, 'buku besar pengguna terhapus');
  assert.equal(w.storage.usage.count(DAY, 'user', 'U1'), 0, 'penghitung pengguna terhapus');
  assert.equal(w.storage.usage.count(DAY, 'guild', G), 1, 'penghitung server tetap (agregat)');
  assert.equal(w.conversations.get('C1', 'U1').length, 0, 'memori percakapan terhapus');
  assert.equal(w.trusted.has('U1'), false, 'status Trusted dicabut');
  const logs = w.storage.audit.list({ guildId: G });
  assert.ok(logs.some((r) => r.action === 'warn'), 'log moderasi tetap ada');
  const del = w.storage.audit.list({ guildId: '_system' }).find((r) => r.action === 'user_data_deleted');
  assert.ok(del, 'catatan penghapusan tercatat');
  assert.equal(del.actor_id ?? del.actorId, null, 'tanpa ID aktor');
});

test('batal di langkah konfirmasi: tidak ada data yang dihapus', async () => {
  const w = world();
  await w.consent.handle(button('U1', acceptId));
  await w.consent.handle(button('U1', 'cns:delete-ask'));
  await w.consent.handle(button('U1', 'cns:cancel'));
  assert.equal(w.policy.consentStatus('U1'), 'ok');
});

test('tombol dengan awalan cns: tidak dikenal ditangani lalu dikembalikan false di handler', async () => {
  const w = world();
  const i = button('U1', 'cns:tidak-ada');
  assert.equal(await w.consent.handle(i), false);
});

test('tombol modul lain tidak diambil oleh modul consent', async () => {
  const w = world();
  assert.equal(await w.consent.handle(button('U1', 'sys:confirm:abcdef123456')), false);
});
