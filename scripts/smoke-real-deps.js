'use strict';
/**
 * Smoke test dengan paket ASLI (discord.js, @google/genai, groq-sdk, openai).
 * Tanpa login Discord dan tanpa request jaringan. Jalankan setelah `npm install`:
 *   npm run smoke
 * Yang diperiksa: modul bot bisa dimuat dengan paket asli, client SDK asli bisa
 * dibuat, dan 11 slash command lolos validasi SlashCommandBuilder asli.
 */
process.env.BOT_NO_AUTOSTART = '1';
const assert = require('node:assert/strict');

const bot = require('../index.js');
const { Events } = require('discord.js');
const { buildCommandList } = require('../src/discord/commands');
const { buildModerationCommandList } = require('../src/discord/moderation');
const { buildVerificationCommandList } = require('../src/discord/verification');
const { buildBannedWordCommandList } = require('../src/discord/bannedWords');
const { buildModpassCommandList } = require('../src/discord/wordFilter');
const { buildSoftbanVerifyCommandList } = require('../src/discord/softbanVerify');
const { buildSystemCommandList } = require('../src/discord/system');
const { buildGuildCommandList } = require('../src/discord/guild');
const { buildTanyaCommandList } = require('../src/discord/tanya');
const { buildConsentCommandList } = require('../src/discord/consent');

const providers = bot.buildProviderRegistry({ GEMINI_KEY_1: 'x', GEMINI_KEY_2: 'x', GROQ_KEY: 'x', OPENROUTER_KEY: 'x' });
assert.deepEqual(providers.map((p) => p.id), ['gemini-1', 'gemini-2', 'groq-1', 'openrouter-1']);
for (const p of providers) assert.equal(typeof p.generateReply, 'function', `${p.id} tanpa generateReply`);

assert.equal(typeof Events.ClientReady, 'string');

const commands = buildCommandList(); // sudah berupa JSON; validasi SlashCommandBuilder asli terjadi di dalam fungsi ini
assert.equal(commands.length, 11);
const modCommands = buildModerationCommandList(); // validasi SlashCommandBuilder asli untuk command moderasi
assert.deepEqual(modCommands.map((c) => c.name), ['warn', 'warnings', 'warning-remove', 'modconfig', 'backup']);
for (const c of modCommands) assert.ok(c.description, `command ${c.name} tanpa deskripsi`);
const verifyCommands = buildVerificationCommandList(); // validasi builder asli: subcommand, opsi role/channel
assert.deepEqual(verifyCommands.map((c) => c.name), ['verification']);
assert.deepEqual(verifyCommands[0].options.map((o) => o.name), ['setup', 'question', 'panel', 'public', 'status']);
const bwCommands = buildBannedWordCommandList(); // validasi builder asli: pilihan mode, tipe channel, subcommand
assert.deepEqual(bwCommands.map((c) => c.name), ['banned-word']);
assert.deepEqual(bwCommands[0].options.map((o) => o.name), ['add', 'edit', 'remove', 'list', 'test', 'exempt-role', 'exempt-channel']);
const passCommands = buildModpassCommandList(); // validasi builder asli
assert.deepEqual(passCommands[0].options.map((o) => o.name), ['list', 'info', 'revoke']);
const sbCommands = buildSoftbanVerifyCommandList(); // validasi builder asli
assert.deepEqual(sbCommands[0].options.map((o) => o.name), ['start', 'approve', 'reject', 'cancel', 'status']);
const guildCommands = buildGuildCommandList();
assert.deepEqual(guildCommands.map((c) => c.name), ['guild']);
assert.deepEqual(guildCommands[0].options.map((o) => o.name), ['authorize', 'revoke', 'disable', 'configure', 'info', 'list']);
const consentCommands = buildConsentCommandList();
assert.deepEqual(consentCommands.map((c) => c.name), ['terms', 'privacy']);
const tanyaCommands = buildTanyaCommandList();
assert.deepEqual(tanyaCommands.map((c) => c.name), ['tanya']);
assert.deepEqual(tanyaCommands[0].options.map((o) => o.name), ['prompt', 'gambar', 'gambar_2', 'gambar_3']);
assert.deepEqual(tanyaCommands[0].options.map((o) => o.type), [3, 11, 11, 11]); // string + 3 attachment
const sysCommands = buildSystemCommandList(); // validasi builder asli: subcommand dan pilihan provider
assert.deepEqual(sysCommands.map((c) => c.name), ['system']);
assert.deepEqual(sysCommands[0].options.map((o) => o.name), ['status', 'pause', 'public-shutdown', 'shutdown', 'resume', 'provider-disable', 'provider-enable', 'usage', 'health-reset', 'trusted-add', 'trusted-remove', 'trusted-list']);
for (const c of commands) assert.ok(c.name && c.description, `command tanpa nama/deskripsi: ${JSON.stringify(c).slice(0, 80)}`);

// Database SQLite (node:sqlite bawaan Node) di folder sementara: buka, tulis, baca, tutup.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initStorage } = require('../src/storage');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovelia-smoke-'));
const errors = [];
const storage = initStorage({ dbPath: path.join(dir, 'smoke.sqlite'), log: { log() {}, error: (m) => errors.push(m) } });
assert.ok(storage, `database gagal dibuka: ${errors.join(' | ')}`);
storage.settings.set('G', 'k', 1);
assert.equal(storage.settings.get('G', 'k'), 1);
storage.close();
fs.rmSync(dir, { recursive: true, force: true });

console.log(`OK — ${providers.length} provider, ${commands.length} + ${modCommands.length} + ${verifyCommands.length} + ${bwCommands.length} + ${passCommands.length} + ${sbCommands.length} + ${sysCommands.length} + ${guildCommands.length} + ${tanyaCommands.length} + ${consentCommands.length} slash command, event ready = "${Events.ClientReady}", SQLite OK`);
