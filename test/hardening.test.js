'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

process.env.OWNER_ID = 'OWNER1';
const P = { KickMembers: 2n, BanMembers: 4n, MentionEveryone: 8n };
const state = { blocklist: {}, responders: {}, modelConfig: {}, welcomeConfig: { welcome: {} },
  saveBlocklist() {}, saveModelConfig() {}, saveResponders() {}, saveWelcomeConfig() {} };
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'discord.js') return { MessageFlags: { Ephemeral: 64 }, PermissionFlagsBits: P };
  if (request === '../storage/state') return state;
  return load.call(this, request, ...rest);
};
const { registerInteractionHandler } = require('../src/discord/interactions');
Module._load = load;

let handler;
registerInteractionHandler({ on: (_e, fn) => { handler = fn; } }, []);

function fake({ cmd, userId = 'U1', perms = [], modal }) {
  const i = {
    commandName: cmd, customId: modal, user: { id: userId }, replies: [], sent: [],
    memberPermissions: { has: (p) => perms.includes(p) },
    channel: { send: async (m) => i.sent.push(m) },
    options: { getString: () => 'halo @everyone', getUser: () => ({ id: 'T' }) },
    fields: { getTextInputValue: () => 'x' },
    isAutocomplete: () => false, isChatInputCommand: () => !modal, isModalSubmit: () => Boolean(modal),
    reply: async (m) => i.replies.push(m.content),
  };
  return i;
}

test('data global: semua command khusus owner ditolak untuk admin server lain', async () => {
  for (const cmd of ['setwelcome', 'testwelcome', 'create', 'edit', 'list', 'delete', 'blockuser', 'unblockuser']) {
    const i = fake({ cmd, perms: Object.values(P) });
    await handler(i);
    assert.match(i.replies[0], /khusus untuk owner bot/, cmd);
  }
  assert.deepEqual(state.blocklist, {});
});

test('modal create/edit dari non-owner tidak menyimpan apa pun', async () => {
  for (const modal of ['create:hai', 'edit:hai']) await handler(fake({ modal }));
  assert.deepEqual(state.responders, {});
});

test('echo: butuh Kick ATAU Ban (atau owner)', async () => {
  const no = fake({ cmd: 'echo' }); await handler(no);
  assert.equal(no.sent.length, 0);
  for (const opts of [{ perms: [P.KickMembers] }, { perms: [P.BanMembers] }, { userId: 'OWNER1' }]) {
    const i = fake({ cmd: 'echo', ...opts }); await handler(i);
    assert.equal(i.sent.length, 1);
    assert.deepEqual(i.sent[0].allowedMentions.parse, ['users']);
  }
  const all = fake({ cmd: 'echo', perms: [P.KickMembers, P.MentionEveryone] }); await handler(all);
  assert.ok(all.sent[0].allowedMentions.parse.includes('everyone'));
});

test('client memakai allowedMentions default yang aman', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(src, /allowedMentions: \{ parse: \['users'\], repliedUser: true \}/);
});
