'use strict';

/* =========================================================================
 * /terms dan /privacy — persetujuan ketentuan untuk fitur AI, dan penghapusan data pengguna.
 *  - Semua tombol ephemeral: hanya pengguna yang memanggil perintah yang bisa menekannya.
 *  - Tombol menerima versi ketentuan di customId; versi yang sudah berubah ditolak (harus baca ulang).
 *  - Penghapusan data: hanya data pribadi pengguna yang bisa dihapus bot. Lihat rincian di PRIVACY.md.
 * ========================================================================= */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } = require('discord.js');
const { TERMS_VERSION, PRIVACY_VERSION } = require('../core/legal');

const SUMMARY_EN = 'Ovelia AI features send your questions (and any images) to third-party AI providers, including Google\'s free tier, where human reviewers may read them. Do not send sensitive information. AI features are for users aged 18 or older (self-declared). You can withdraw consent at any time.';
const SUMMARY_ID = 'Fitur AI Ovelia mengirim pertanyaan (dan gambar jika ada) ke penyedia AI pihak ketiga, termasuk tier gratis Google yang dapat dibaca peninjau manusia. Jangan kirim informasi sensitif. Fitur AI hanya untuk usia 18 tahun ke atas (pernyataan diri). Anda dapat menarik persetujuan kapan saja.';
const DELETE_NOTE_EN = 'Deleted: your AI consent record, your usage history, your in-memory conversation, and your Trusted status. Not deleted: moderation logs, warnings, blocklist entries, and audit records, which the server needs for safety and which may contain your ID. Data already sent to AI providers must be requested from them directly.';
const DELETE_NOTE_ID = 'Dihapus: catatan persetujuan AI, riwayat pemakaian, riwayat percakapan di memori, dan status Trusted. Tidak dihapus: log moderasi, peringatan, daftar blokir, dan catatan audit, yang dibutuhkan server untuk keamanan dan mungkin memuat ID Anda. Data yang sudah dikirim ke penyedia AI harus diminta langsung ke penyedia.';

function buildConsentCommandList() {
  return [
    new SlashCommandBuilder().setName('terms').setDescription('Read and manage your consent to the Ovelia AI terms'),
    new SlashCommandBuilder().setName('privacy').setDescription('View the privacy summary and delete your data'),
  ].map((c) => c.toJSON());
}

function createConsent({ storage, usage, conversations, trusted, repoUrl = process.env.REPO_URL, log = console, now = Date.now }) {
  const link = (file) => (typeof repoUrl === 'string' && /^https:\/\/\S+$/.test(repoUrl.trim()) ? `\n${repoUrl.trim().replace(/\/$/, '')}/blob/main/${file}` : '');
  const ephemeral = (i, content, components = []) => (i.deferred || i.replied
    ? i.editReply({ content, components, allowedMentions: { parse: [] } })
    : i.reply({ content, components, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }));
  const update = (i, content) => i.update({ content, components: [], allowedMentions: { parse: [] } });

  function statusOf(userId) {
    const row = storage.consents.get(userId);
    if (!row) return 'none';
    if (row.withdrawnAt) return 'withdrawn';
    if (row.termsVersion !== TERMS_VERSION || row.privacyVersion !== PRIVACY_VERSION) return 'outdated';
    return row.age18Confirmed ? 'ok' : 'none';
  }

  const STATUS_TEXT = {
    none: 'Status: belum menyetujui / not yet accepted.',
    withdrawn: 'Status: persetujuan ditarik / withdrawn.',
    outdated: 'Status: ketentuan berubah, perlu persetujuan ulang / terms changed, re-consent needed.',
    ok: `Status: disetujui (versi ketentuan ${TERMS_VERSION}) / accepted (terms version ${TERMS_VERSION}).`,
  };

  function termsView(userId) {
    const status = statusOf(userId);
    const text = [
      '📜 **Ketentuan Ovelia / Ovelia terms**', '',
      SUMMARY_ID, '', SUMMARY_EN, '',
      STATUS_TEXT[status], `Dokumen lengkap / Full text: TERMS.md, PRIVACY.md${link('TERMS.md')}`,
    ].join('\n');
    const row = status === 'ok'
      ? [new ButtonBuilder().setCustomId('cns:withdraw').setLabel('Tarik persetujuan / Withdraw').setStyle(ButtonStyle.Danger)]
      : [
        new ButtonBuilder().setCustomId(`cns:accept:${TERMS_VERSION}:${PRIVACY_VERSION}`).setLabel('Saya setuju, saya 18+ / I agree, I am 18+').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('cns:cancel').setLabel('Batal / Cancel').setStyle(ButtonStyle.Secondary),
      ];
    return { text, components: [new ActionRowBuilder().addComponents(...row)] };
  }

  function privacyView() {
    const text = [
      '🔒 **Privasi Ovelia / Ovelia privacy**', '',
      `Versi / version: ${PRIVACY_VERSION}`, '',
      'Hapus data saya akan menghapus data pribadi yang bisa dihapus bot. / Deleting your data removes the personal data the bot can delete.', '',
      DELETE_NOTE_ID, '', DELETE_NOTE_EN,
      `\nDokumen lengkap / Full text: PRIVACY.md${link('PRIVACY.md')}`,
    ].join('\n');
    return { text, components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('cns:delete-ask').setLabel('Hapus data saya / Delete my data').setStyle(ButtonStyle.Danger),
    )] };
  }

  function deleteUserData(userId) {
    return storage.db.transaction(() => {
      const consentRemoved = storage.consents.remove(userId);
      const usageRemoved = storage.usage.deleteUser(userId);
      const trustedWas = trusted ? trusted.has(userId) : false;
      if (trustedWas) trusted.remove(userId, { actorId: null }); // catatan audit tetap, tanpa aktor
      const memoryCleared = conversations.clearUser(userId);
      storage.audit.log({
        guildId: '_system', action: 'user_data_deleted', actorId: null,
        details: { consent: consentRemoved, ledger: usageRemoved.ledger, counters: usageRemoved.counters, trusted: trustedWas, memory: memoryCleared },
      });
      return { consentRemoved, usageRemoved, trustedWas, memoryCleared };
    });
  }

  async function handleCommand(i) {
    const userId = String(i.user.id);
    if (i.commandName === 'terms') {
      const v = termsView(userId);
      return ephemeral(i, v.text, v.components);
    }
    const v = privacyView();
    return ephemeral(i, v.text, v.components);
  }

  async function handleButton(i) {
    const userId = String(i.user.id);
    const id = i.customId;
    if (id === 'cns:cancel') return update(i, 'Dibatalkan. Tidak ada perubahan. / Cancelled. Nothing changed.');
    if (id === 'cns:withdraw') {
      storage.consents.withdraw(userId, now());
      return update(i, 'Persetujuan ditarik. Fitur AI dihentikan untuk Anda. / Consent withdrawn. AI features are now off for you.');
    }
    const acc = /^cns:accept:([^:]+):([^:]+)$/.exec(id);
    if (acc) {
      if (acc[1] !== TERMS_VERSION || acc[2] !== PRIVACY_VERSION) {
        return update(i, 'Ketentuan sudah berubah. Jalankan /terms lagi untuk membaca versi terbaru. / The terms changed. Run /terms again to read the latest version.');
      }
      storage.consents.accept(userId, { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, at: now() });
      return update(i, '✅ Terima kasih. Fitur AI aktif untuk Anda. / Thank you. AI features are now enabled for you.');
    }
    if (id === 'cns:delete-ask') {
      return i.update({
        content: '⚠️ Ini menghapus data di atas dan tidak bisa dibatalkan. Tekan Konfirmasi untuk melanjutkan. / This deletes the data above and cannot be undone. Press Confirm to continue.',
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('cns:delete-yes').setLabel('Konfirmasi hapus / Confirm deletion').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('cns:cancel').setLabel('Batal / Cancel').setStyle(ButtonStyle.Secondary),
        )],
        allowedMentions: { parse: [] },
      });
    }
    if (id === 'cns:delete-yes') {
      const r = deleteUserData(userId);
      log.log(`[Privacy] data pengguna dihapus atas permintaan sendiri (consent:${r.consentRemoved}, ledger:${r.usageRemoved.ledger}, counters:${r.usageRemoved.counters})`);
      return update(i, `✅ Data Anda sudah dihapus. / Your data has been deleted.\n\n${DELETE_NOTE_ID}\n\n${DELETE_NOTE_EN}`);
    }
    return false;
  }

  async function handle(i) {
    try {
      if (i.isButton?.() && typeof i.customId === 'string' && i.customId.startsWith('cns:')) {
        const r = await handleButton(i);
        return r !== false;
      }
      if (!i.isChatInputCommand?.() || (i.commandName !== 'terms' && i.commandName !== 'privacy')) return false;
      await handleCommand(i);
      return true;
    } catch (err) {
      log.error(`[Consent] gagal: ${err.message}`);
      const msg = '❌ Terjadi kesalahan. Coba lagi nanti. / Something went wrong. Please try again later.';
      await (i.replied || i.deferred ? i.followUp({ content: msg, flags: MessageFlags.Ephemeral }) : i.reply({ content: msg, flags: MessageFlags.Ephemeral })).catch(() => {});
      return true;
    }
  }

  return { handle, statusOf, deleteUserData };
}

module.exports = { buildConsentCommandList, createConsent };
