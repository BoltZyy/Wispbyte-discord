'use strict';

/* =========================================================================
 * /guild — otorisasi server AI (khusus owner bot; ManageGuild TIDAK memberi akses ini).
 *   authorize <guild_id> [note]   -> status authorized (kuota default 50/hari)
 *   revoke <guild_id>             -> kembali ke public (kuota public)
 *   disable <guild_id>            -> AI mati di server itu (diam, termasuk Trusted)
 *   configure <guild_id> daily_limit -> kuota harian server authorized (0 = default)
 *   info <guild_id>               -> tier efektif, kuota, pemakaian hari ini
 *   list                          -> catatan terbaru
 * Server utama (OWNER_GUILD_ID) tidak memakai tabel ini: tier-nya dari env.
 * ========================================================================= */
const { ActionRowBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const { dayKey } = require('../ai/usage');

const MSG_OWNER_ONLY = '❌ Command ini khusus untuk owner bot. Izin ManageGuild tidak memberi akses ke /guild.';
const MSG_HOME = 'ℹ️ Ini server utama (OWNER_GUILD_ID). Tier-nya ditentukan dari env, tidak perlu diotorisasi.';

function buildGuildCommandList() {
  return [
    new SlashCommandBuilder().setName('guild').setDescription('[Owner] Kelola otorisasi server AI')
      .addSubcommand((s) => s.setName('authorize').setDescription('[Owner] Otorisasi server untuk AI')
        .addStringOption((o) => o.setName('guild_id').setDescription('ID server Discord').setRequired(true))
        .addStringOption((o) => o.setName('note').setDescription('Catatan (opsional)').setMaxLength(200)))
      .addSubcommand((s) => s.setName('revoke').setDescription('[Owner] Cabut otorisasi (kembali ke public)')
        .addStringOption((o) => o.setName('guild_id').setDescription('ID server Discord').setRequired(true)))
      .addSubcommand((s) => s.setName('disable').setDescription('[Owner] Matikan AI di server (diam, termasuk Trusted)')
        .addStringOption((o) => o.setName('guild_id').setDescription('ID server Discord').setRequired(true)))
      .addSubcommand((s) => s.setName('configure').setDescription('[Owner] Atur kuota harian server authorized')
        .addStringOption((o) => o.setName('guild_id').setDescription('ID server Discord').setRequired(true))
        .addIntegerOption((o) => o.setName('daily_limit').setDescription('Permintaan per hari (0 = default)').setRequired(true).setMinValue(0).setMaxValue(10000)))
      .addSubcommand((s) => s.setName('info').setDescription('[Owner] Status dan pemakaian server')
        .addStringOption((o) => o.setName('guild_id').setDescription('ID server Discord').setRequired(true)))
      .addSubcommand((s) => s.setName('list').setDescription('[Owner] Daftar catatan server terbaru')),
  ].map((c) => c.toJSON());
}

function createGuildAdmin({ storage, ownerId, ownerGuildId, defaults = {}, now = Date.now, log = console }) {
  const isOwner = (i) => String(i.user.id) === String(ownerId);
  const reply = (i, content) => (i.deferred || i.replied
    ? i.editReply({ content, allowedMentions: { parse: [] } })
    : i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }));
  const TIER = { owner: 'owner (env)', authorized: 'authorized', public: 'public', disabled: 'disabled (AI mati)' };
  const authDefault = defaults.authorizedGuild ?? 50;

  function effectiveTier(guildId) {
    if (ownerGuildId && String(guildId) === String(ownerGuildId)) return 'owner';
    return storage.guilds.get(guildId)?.status ?? 'public';
  }

  function change(i, guildId, status, note, actorId) {
    storage.db.transaction(() => {
      storage.guilds.setStatus(guildId, status, { actorId, note });
      storage.audit.log({ guildId, action: `guild_${status}`, actorId, reason: note, details: { status } });
    });
  }

  async function handleCommand(i) {
    if (!isOwner(i)) return reply(i, MSG_OWNER_ONLY);
    const sub = i.options.getSubcommand();
    const actorId = i.user.id;
    if (!storage) return reply(i, '❌ Database tidak tersedia; tidak ada perubahan.');
    try {
      if (sub === 'list') {
        const rows = storage.guilds.list({ limit: 25 });
        if (!rows.length) return reply(i, `ℹ️ Belum ada catatan server. Server utama (${ownerGuildId || 'belum diatur'}) memakai env.`);
        return reply(i, ['📋 **Catatan server** (terbaru dulu)', ...rows.map((r) =>
          `• \`${r.guildId}\` — ${TIER[r.status]}${r.dailyLimit ? ` · ${r.dailyLimit}/hari` : ''}${r.note ? ` · ${r.note}` : ''}`)].join('\n'));
      }

      const guildId = storage.guilds.assertGuildId(i.options.getString('guild_id', true));
      if (sub === 'info') {
        const tier = effectiveTier(guildId);
        const row = storage.guilds.get(guildId);
        const used = storage.usage.count(dayKey(now()), 'guild', guildId);
        const limit = tier === 'owner' ? 'tanpa kuota server' : tier === 'authorized'
          ? `${row?.dailyLimit ?? authDefault}/hari${row?.dailyLimit ? '' : ' (default)'}`
          : tier === 'public' ? `${defaults.publicGuild ?? 10}/hari` : '—';
        return reply(i, [`🔎 **Server** \`${guildId}\``, `Tier: ${TIER[tier]}`, `Kuota server: ${limit}`,
          `Dipakai hari ini (UTC): ${used}`, row?.note ? `Catatan: ${row.note}` : null].filter(Boolean).join('\n'));
      }

      if (ownerGuildId && guildId === String(ownerGuildId)) return reply(i, MSG_HOME);

      if (sub === 'authorize') {
        const note = i.options.getString('note') ?? null;
        change(i, guildId, 'authorized', note, actorId);
        log.log(`[Guild] ${guildId} diotorisasi (oleh owner)`);
        return reply(i, `✅ Server \`${guildId}\` diotorisasi. Kuota default ${authDefault}/hari (atur dengan /guild configure).`);
      }
      if (sub === 'revoke') {
        change(i, guildId, 'public', null, actorId);
        log.log(`[Guild] ${guildId} dicabut otorisasinya (oleh owner)`);
        return reply(i, `✅ Otorisasi server \`${guildId}\` dicabut. Kembali ke tier public.`);
      }
      if (sub === 'disable') {
        change(i, guildId, 'disabled', null, actorId);
        log.log(`[Guild] ${guildId} dinonaktifkan (oleh owner)`);
        return reply(i, `🔇 AI dinonaktifkan di server \`${guildId}\`. Bot diam di sana, termasuk untuk Trusted.`);
      }
      if (sub === 'configure') {
        const limit = i.options.getInteger('daily_limit', true);
        const row = storage.guilds.get(guildId);
        if (row?.status !== 'authorized') return reply(i, '❌ Server itu belum diotorisasi. Jalankan /guild authorize dulu.');
        storage.db.transaction(() => {
          storage.guilds.setDailyLimit(guildId, limit === 0 ? null : limit, { actorId });
          storage.audit.log({ guildId, action: 'guild_configure', actorId, details: { daily_limit: limit } });
        });
        return reply(i, limit === 0
          ? `✅ Kuota server \`${guildId}\` kembali ke default (${authDefault}/hari).`
          : `✅ Kuota server \`${guildId}\` diatur ke ${limit}/hari.`);
      }
      return reply(i, '❌ Subcommand tidak dikenal.');
    } catch (err) {
      log.error(`[Guild] /guild ${sub} gagal: ${err.message}`);
      return reply(i, `❌ ${err.message} Tidak ada perubahan.`);
    }
  }

  async function handle(i) {
    if (!i.isChatInputCommand?.() || i.commandName !== 'guild') return false;
    await handleCommand(i);
    return true;
  }

  return { handle };
}

module.exports = { buildGuildCommandList, createGuildAdmin };
