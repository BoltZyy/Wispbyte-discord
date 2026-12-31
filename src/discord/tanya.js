'use strict';

/* =========================================================================
 * /tanya — slash command AI. Memakai jalur yang SAMA dengan !tanya (src/ai/ask.js).
 *  - Penolakan (kuota, kebijakan, server nonaktif) dibalas EPHEMERAL sebelum defer.
 *  - Jawaban diterima: publik. Jawaban panjang dipecah ke followUp.
 *  - Mention tidak pernah mem-ping (allowedMentions kosong).
 * ========================================================================= */
const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const { splitMessage } = require('../core/text');
const { MSG_GENERIC } = require('../ai/ask');

const MSG_SILENT = '🔇 Layanan AI tidak aktif di server ini.';

function buildTanyaCommandList() {
  return [
    new SlashCommandBuilder().setName('tanya').setDescription('Tanya sesuatu ke Ovelia AI')
      .addStringOption((o) => o.setName('prompt').setDescription('Pertanyaanmu').setRequired(true).setMaxLength(1500)),
  ].map((c) => c.toJSON());
}

function createTanya({ ask, quotaNotifier, ownerId, log = console }) {
  async function handle(i) {
    if (!i.isChatInputCommand?.() || i.commandName !== 'tanya') return false;
    const prompt = String(i.options.getString('prompt', true) ?? '').trim();
    if (!prompt) {
      await i.reply({ content: 'Tulis pertanyaanmu dulu ya.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const prep = ask.prepare({
      guildId: i.guildId, userId: i.user.id, isOwner: String(i.user.id) === String(ownerId),
      channelId: i.channelId, entry: 'slash',
    });
    if (!prep.ok) {
      const content = prep.quota ? quotaNotifier.text(prep.quota) : (prep.silent ? MSG_SILENT : prep.message);
      await i.reply({ content, flags: MessageFlags.Ephemeral });
      return true;
    }

    await i.deferReply();
    let res;
    try {
      res = await ask.run(prep.ticket, { userMessage: prompt });
    } catch (err) {
      ask.abandon(prep.ticket);
      log.error(`[Tanya] ${err?.message}`);
      res = { ok: false, message: MSG_GENERIC };
    }
    const chunks = res.ok ? splitMessage(res.text) : [res.message];
    await i.editReply({ content: chunks[0], allowedMentions: { parse: [] } });
    for (const c of chunks.slice(1)) await i.followUp({ content: c, allowedMentions: { parse: [] } });
    return true;
  }
  return { handle };
}

module.exports = { buildTanyaCommandList, createTanya };
