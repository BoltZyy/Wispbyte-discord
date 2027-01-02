'use strict';

/* =========================================================================
 * /system — kontrol kill switch AI (khusus owner bot, dicek di handler).
 *  - pause / public-shutdown: langsung.
 *  - shutdown (global) dan resume: WAJIB konfirmasi tombol kedua (sekali pakai, 60 dtk).
 *  - provider-disable / provider-enable: langsung.
 * Setiap perubahan dicatat di audit (lewat killSwitch). Gagal = tidak ada perubahan.
 * ========================================================================= */
const crypto = require('crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } = require('discord.js');
const { TtlStore } = require('../core/ttlStore');

const CONFIRM_TTL_MS = 60 * 1000;
const PROVIDER_CHOICES = [
  { name: 'Gemini', value: 'gemini' },
  { name: 'Groq', value: 'groq' },
  { name: 'OpenRouter', value: 'openrouter' },
];
const MODE_LABEL = {
  normal: 'Normal (AI aktif)',
  pause: 'Pause (semua AI dijeda)',
  public_shutdown: 'Public shutdown (server publik dihentikan)',
  global_shutdown: 'Global shutdown (semua AI dihentikan)',
};
const MSG_OWNER_ONLY = '❌ Command ini khusus untuk owner bot.';

function buildSystemCommandList() {
  return [
    new SlashCommandBuilder().setName('system').setDescription('[Owner] Kontrol layanan AI global')
      .addSubcommand((s) => s.setName('status').setDescription('[Owner] Lihat mode AI dan provider'))
      .addSubcommand((s) => s.setName('pause').setDescription('[Owner] Hentikan semua permintaan AI baru'))
      .addSubcommand((s) => s.setName('public-shutdown').setDescription('[Owner] Hentikan AI untuk server publik'))
      .addSubcommand((s) => s.setName('shutdown').setDescription('[Owner] Hentikan SEMUA AI termasuk owner (perlu konfirmasi)')
        .addStringOption((o) => o.setName('reason').setDescription('Alasan singkat').setMaxLength(200)))
      .addSubcommand((s) => s.setName('resume').setDescription('[Owner] Aktifkan kembali AI (perlu konfirmasi)'))
      .addSubcommand((s) => s.setName('provider-disable').setDescription('[Owner] Nonaktifkan satu provider AI')
        .addStringOption((o) => o.setName('provider').setDescription('Provider').setRequired(true).addChoices(...PROVIDER_CHOICES)))
      .addSubcommand((s) => s.setName('provider-enable').setDescription('[Owner] Aktifkan kembali satu provider AI')
        .addStringOption((o) => o.setName('provider').setDescription('Provider').setRequired(true).addChoices(...PROVIDER_CHOICES)))
      .addSubcommand((s) => s.setName('usage').setDescription('[Owner] Lihat pemakaian AI hari ini'))
      .addSubcommand((s) => s.setName('health-reset').setDescription('[Owner] Hapus semua cooldown kesehatan provider'))
      .addSubcommand((s) => s.setName('trusted-add').setDescription('[Owner] Jadikan pengguna Trusted (tanpa kuota harian)')
        .addUserOption((o) => o.setName('user').setDescription('Pengguna').setRequired(true)))
      .addSubcommand((s) => s.setName('trusted-remove').setDescription('[Owner] Cabut status Trusted')
        .addUserOption((o) => o.setName('user').setDescription('Pengguna').setRequired(true)))
      .addSubcommand((s) => s.setName('trusted-list').setDescription('[Owner] Daftar pengguna Trusted')),
  ].map((c) => c.toJSON());
}

function createSystem({ killSwitch, ownerId, usage = null, trusted = null, health = null, log = console, now = Date.now, confirmTtlMs = CONFIRM_TTL_MS }) {
  const pending = new TtlStore({ now }); // token -> { mode, reason, actorId }, sekali pakai

  const isOwner = (i) => String(i.user.id) === String(ownerId);
  const reply = (i, content, extra = {}) => (i.deferred || i.replied
    ? i.editReply({ content, ...extra })
    : i.reply({ content, flags: MessageFlags.Ephemeral, ...extra }));

  function healthLines() {
    if (!health) return [];
    const snap = health.snapshot();
    if (!snap.length) return ['Kesehatan provider: normal (tidak ada cooldown)'];
    return ['Kesehatan provider:', ...snap.map((h) => `• ${h.id}: ${h.state}${h.cooldownRemainingMs ? ` ${Math.ceil(h.cooldownRemainingMs / 1000)} dtk` : ''} (${h.lastClass})`)];
  }

  function statusText() {
    const mode = killSwitch.getMode();
    const disabled = killSwitch.getDisabledProviders();
    return [
      '⚙️ **Status AI**',
      `Mode: ${MODE_LABEL[mode]}`,
      `Provider nonaktif: ${disabled.length ? disabled.join(', ') : '(tidak ada)'}`,
      ...healthLines(),
    ].join('\n');
  }

  function usageText() {
    if (!usage) throw new Error('modul pemakaian tidak aktif');
    const u = usage.today();
    const st = u.byStatus;
    const lines = [
      `📊 **Pemakaian AI hari ini** (UTC ${u.day})`,
      `Permintaan global: ${u.global.used}/${u.global.limit}`,
      `Berhasil: ${st.success || 0} · Gagal: ${st.failed || 0} · Dibatalkan: ${st.cancelled || 0} · Berjalan: ${st.reserved || 0}`,
      `Percobaan provider (termasuk fallback): ${u.attempts}`,
      `Anggaran percobaan provider: ${u.attemptBudget.used}/${u.attemptBudget.limit}`,
      `Gemini Decisions: ${u.decisions.calls} panggilan · sepakat ${u.decisions.agree} · beda ${u.decisions.differ} · fallback ${u.decisions.fallback}`,
      `Permintaan bergambar: ${u.images.requests} (${Math.round((u.images.bytes / (1024 * 1024)) * 10) / 10} MB)`,
    ];
    const cats = Object.entries(u.byCategory || {}).sort((a, b) => b[1] - a[1]);
    if (cats.length) lines.push('Kategori routing: ' + cats.map(([c, n]) => `${c} ${n}`).join(' · '));
    if (u.byGuild.length) lines.push('Server teratas: ' + u.byGuild.map((g) => `${g.guildId} (${g.n})`).join(', '));
    lines.push('Token dan biaya: belum dicatat (provider belum melaporkan).');
    return lines.join('\n');
  }

  /** Membuat pesan konfirmasi dua tombol. Tombol hanya berlaku sekali dan sampai confirmTtlMs. */
  function askConfirm(actorId, mode, reason) {
    killSwitch.getMode(); // gagal lebih awal bila database tidak bisa dibaca
    const token = crypto.randomBytes(6).toString('hex');
    pending.set(token, { mode, reason, actorId }, confirmTtlMs);
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`sys:confirm:${token}`).setLabel('Konfirmasi').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`sys:cancel:${token}`).setLabel('Batal').setStyle(ButtonStyle.Secondary),
    );
    return row;
  }

  async function handleCommand(i) {
    if (!isOwner(i)) return reply(i, MSG_OWNER_ONLY);
    const sub = i.options.getSubcommand();
    const actorId = i.user.id;
    try {
      if (sub === 'status') return reply(i, statusText());

      if (sub === 'pause' || sub === 'public-shutdown') {
        const mode = sub === 'pause' ? 'pause' : 'public_shutdown';
        const r = killSwitch.setMode(mode, { actorId });
        log.log(`[AI] Mode ${r.from} → ${r.to} (oleh owner)`);
        return reply(i, `✅ Mode AI: **${MODE_LABEL[mode]}**.`);
      }

      if (sub === 'shutdown') {
        const row = askConfirm(actorId, 'global_shutdown', i.options.getString('reason') ?? null);
        return reply(i, '⚠️ Ini menghentikan **SEMUA** AI, termasuk untuk owner. Tekan **Konfirmasi** dalam 60 detik untuk melanjutkan.', { components: [row] });
      }

      if (sub === 'resume') {
        const row = askConfirm(actorId, 'normal', null);
        return reply(i, '⚠️ Mengaktifkan kembali AI. Tekan **Konfirmasi** dalam 60 detik untuk melanjutkan.', { components: [row] });
      }

      if (sub === 'provider-disable' || sub === 'provider-enable') {
        const type = i.options.getString('provider');
        const enabled = sub === 'provider-enable';
        killSwitch.setProviderEnabled(type, enabled, { actorId });
        log.log(`[AI] Provider ${type} ${enabled ? 'diaktifkan' : 'dinonaktifkan'} (oleh owner)`);
        return reply(i, `✅ Provider **${type}** ${enabled ? 'diaktifkan kembali' : 'dinonaktifkan'}.`);
      }
      if (sub === 'usage') return reply(i, usageText());
      if (sub === 'health-reset') {
        if (!health) throw new Error('modul kesehatan tidak aktif');
        const n = health.reset();
        log.log(`[AI] Cooldown kesehatan dihapus (${n} entri, oleh owner)`);
        return reply(i, `✅ ${n} entri kesehatan provider dihapus. Semua provider dicoba lagi.`);
      }

      if (sub === 'trusted-list') {
        if (!trusted) throw new Error('modul trusted tidak aktif');
        const list = trusted.list();
        return reply(i, list.length ? `🤝 **Trusted** (${list.length}):\n${list.map((id) => `<@${id}> (${id})`).join('\n')}` : '🤝 Belum ada pengguna Trusted.', { allowedMentions: { parse: [] } });
      }

      if (sub === 'trusted-add' || sub === 'trusted-remove') {
        if (!trusted) throw new Error('modul trusted tidak aktif');
        const target = i.options.getUser('user', true);
        if (sub === 'trusted-add' && target.bot) return reply(i, '❌ Bot tidak bisa dijadikan Trusted.');
        const r = sub === 'trusted-add' ? trusted.add(target.id, { actorId }) : trusted.remove(target.id, { actorId });
        log.log(`[AI] Trusted ${sub === 'trusted-add' ? 'ditambah' : 'dicabut'}: ${target.id} (oleh owner)`);
        if (!r.changed) return reply(i, sub === 'trusted-add' ? 'ℹ️ Pengguna itu sudah Trusted.' : 'ℹ️ Pengguna itu memang bukan Trusted.', { allowedMentions: { parse: [] } });
        return reply(i, `✅ <@${target.id}> ${sub === 'trusted-add' ? 'sekarang Trusted' : 'bukan lagi Trusted'}.`, { allowedMentions: { parse: [] } });
      }
      return reply(i, '❌ Subcommand tidak dikenal.');
    } catch (err) {
      log.error(`[System] /system ${sub} gagal: ${err.message}`);
      return reply(i, `❌ Gagal mengubah status AI: ${err.message}. Tidak ada perubahan.`);
    }
  }

  async function handleButton(i) {
    const m = /^sys:(confirm|cancel):([0-9a-f]{12})$/.exec(i.customId);
    if (!m) return false;
    if (!isOwner(i)) {
      await i.reply({ content: MSG_OWNER_ONLY, flags: MessageFlags.Ephemeral });
      return true;
    }
    const entry = pending.get(m[2]);
    pending.delete(m[2]); // sekali pakai, apa pun hasilnya
    const done = (content) => i.update({ content, components: [] });
    if (!entry) { await done('⌛ Konfirmasi sudah kedaluwarsa atau sudah dipakai. Tidak ada perubahan.'); return true; }
    if (m[1] === 'cancel') { await done('Dibatalkan. Tidak ada perubahan.'); return true; }
    try {
      const r = killSwitch.setMode(entry.mode, { actorId: i.user.id, reason: entry.reason });
      log.log(`[AI] Mode ${r.from} → ${r.to} (oleh owner, terkonfirmasi)`);
      await done(`✅ Mode AI: **${MODE_LABEL[entry.mode]}**.`);
    } catch (err) {
      log.error(`[System] konfirmasi gagal: ${err.message}`);
      await done(`❌ Gagal mengubah status AI: ${err.message}. Tidak ada perubahan.`);
    }
    return true;
  }

  /** true kalau interaksi ini milik modul /system (sudah ditangani). */
  async function handle(i) {
    if (i.isButton?.()) return handleButton(i);
    if (!i.isChatInputCommand?.() || i.commandName !== 'system') return false;
    await handleCommand(i);
    return true;
  }

  return { handle, pendingCount: () => pending.size };
}

module.exports = { buildSystemCommandList, createSystem, MODE_LABEL };
