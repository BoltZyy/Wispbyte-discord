'use strict';

/* =========================================================================
 * /terms dan /privacy — persetujuan ketentuan untuk fitur AI, dan penghapusan data pengguna.
 *  - Semua tombol ephemeral: hanya pengguna yang memanggil perintah yang bisa menekannya.
 *  - Tombol menerima versi ketentuan di customId; versi yang sudah berubah ditolak (harus baca ulang).
 *  - Teks bilingual (Indonesia dan Inggris) sesuai spesifikasi; tautan dokumen lengkap ke GitHub.
 *  - Penghapusan data: hanya data pribadi pengguna yang bisa dihapus bot. Lihat rincian di PRIVACY.md.
 * ========================================================================= */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } = require('discord.js');
const { TERMS_VERSION, PRIVACY_VERSION, TERMS_URL, PRIVACY_URL } = require('../core/legal');

const TERMS_BODY = [
  'Sebelum menggunakan fitur AI Ovelia, harap baca dan setujui Ketentuan Penggunaan terlebih dahulu.',
  'Before using Ovelia\'s AI features, please read and accept the Terms of Use first.',
  '',
  'Fitur AI mengirimkan teks pertanyaan dan gambar (jika ada) kepada penyedia AI pihak ketiga, termasuk Google Gemini melalui layanan gratisnya. Konten yang dikirim melalui layanan tersebut dapat digunakan untuk meningkatkan produk Google dan mungkin ditinjau oleh manusia.',
  'AI features send your question text and any images (if attached) to third-party AI providers, including Google Gemini through its free service. Content sent through that service may be used to improve Google products and may be reviewed by humans.',
  '',
  'Jangan kirim informasi sensitif, rahasia, atau data pribadi milik orang lain.',
  'Do not send sensitive, confidential, or other people\'s personal information.',
  '',
  'Fitur AI hanya ditujukan bagi pengguna berusia 18 tahun ke atas. Pernyataan usia ini berdasarkan pengakuan pengguna dan tidak diverifikasi oleh bot.',
  'AI features are only intended for users aged 18 or older. This age statement is based on the user\'s own declaration and is not verified by the bot.',
  '',
  'Anda dapat menarik persetujuan kapan saja melalui "/terms". Setelah persetujuan ditarik, akses ke fitur AI akan dihentikan.',
  'You can withdraw your consent at any time via "/terms". Once consent is withdrawn, access to AI features will stop.',
].join('\n');

const PRIVACY_BODY = [
  'Anda dapat meminta penghapusan data pribadi melalui fitur penghapusan data Ovelia.',
  'You can request deletion of your personal data through Ovelia\'s data deletion feature.',
  '',
  'Data yang dapat dihapus:',
  '- Catatan persetujuan penggunaan AI.',
  '- Riwayat pemakaian.',
  '- Riwayat percakapan sementara yang tersimpan di memori bot.',
  '- Status Trusted (akses khusus yang diberikan oleh operator).',
  'Data that can be deleted:',
  '- Your AI usage consent record.',
  '- Your usage history.',
  '- Temporary conversation history kept in the bot\'s memory.',
  '- Trusted status (special access granted by the operator).',
  '',
  'Data yang tidak ikut dihapus:',
  '- Log moderasi.',
  '- Catatan peringatan.',
  '- Daftar blokir.',
  '- Catatan audit.',
  'Data that is not deleted:',
  '- Moderation logs.',
  '- Warning records.',
  '- Blocklist entries.',
  '- Audit records.',
  'This data is kept for security and server management purposes, and may contain your Discord ID.',
  '',
  'Perlu diketahui: Data yang sudah dikirim kepada penyedia AI pihak ketiga tidak dapat dihapus oleh Ovelia. Permintaan penghapusan data tersebut harus diajukan langsung kepada penyedia terkait.',
  'Please note: Data already sent to third-party AI providers cannot be deleted by Ovelia. Deletion requests for that data must be made directly to the relevant provider.',
].join('\n');

const STATUS = {
  none: 'Status: Belum menyetujui / Not yet accepted.',
  withdrawn: 'Status: Persetujuan ditarik / Consent withdrawn.',
  outdated: 'Status: Ketentuan berubah, perlu disetujui ulang / Terms changed, please accept again.',
  ok: `Status: Sudah menyetujui (versi ${TERMS_VERSION}) / Accepted (version ${TERMS_VERSION}).`,
};

function buildConsentCommandList() {
  return [
    new SlashCommandBuilder().setName('terms').setDescription('Read and manage your consent to the Ovelia AI terms'),
    new SlashCommandBuilder().setName('privacy').setDescription('View the privacy summary and delete your data'),
  ].map((c) => c.toJSON());
}

function createConsent({ storage, usage, conversations, trusted, log = console, now = Date.now }) {
  const ephemeral = (i, content, components = []) => (i.deferred || i.replied
    ? i.editReply({ content, components, allowedMentions: { parse: [] } })
    : i.reply({ content, components, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }));
  const update = (i, content, components = []) => i.update({ content, components, allowedMentions: { parse: [] } });
  const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);
  const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

  function statusOf(userId) {
    const r = storage.consents.get(userId);
    if (!r) return 'none';
    if (r.withdrawnAt) return 'withdrawn';
    if (r.termsVersion !== TERMS_VERSION || r.privacyVersion !== PRIVACY_VERSION) return 'outdated';
    return r.age18Confirmed ? 'ok' : 'none';
  }

  function termsView(userId) {
    const status = statusOf(userId);
    const content = [
      '📜 **Ketentuan Ovelia / Ovelia Terms**', '',
      TERMS_BODY, '',
      STATUS[status], '',
      `📖 Dokumen lengkap: [Baca Terms of Use](${TERMS_URL})`,
    ].join('\n');
    const components = status === 'ok'
      ? [row(button('cns:withdraw', 'Tarik persetujuan / Withdraw consent', ButtonStyle.Danger))]
      : [row(
        button(`cns:accept:${TERMS_VERSION}:${PRIVACY_VERSION}`, 'Saya setuju dan berusia 18+ / I agree and I\'m 18+', ButtonStyle.Success),
        button('cns:cancel', 'Batal / Cancel', ButtonStyle.Secondary),
      )];
    return { content, components };
  }

  function privacyView() {
    const content = [
      '🔒 **Privasi Ovelia / Ovelia Privacy**', '',
      'Versi / Version: 2 Januari 2027 / 2 January 2027', '',
      PRIVACY_BODY, '',
      `📖 Dokumen lengkap: [Baca Privacy Policy](${PRIVACY_URL})`,
      '',
      '📜 Sebelum menggunakan fitur AI, silakan baca dan setujui Ketentuan Penggunaan Ovelia melalui perintah "/terms".',
      '📜 Before using Ovelia\'s AI features, please read and accept the Terms of Use using "/terms".',
    ].join('\n');
    return { content, components: [row(button('cns:delete-ask', 'Hapus data saya / Delete my data', ButtonStyle.Danger))] };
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
    const v = i.commandName === 'terms' ? termsView(userId) : privacyView();
    return ephemeral(i, v.content, v.components);
  }

  async function handleButton(i) {
    const userId = String(i.user.id);
    const id = i.customId;
    if (id === 'cns:cancel') return update(i, 'Dibatalkan. Tidak ada perubahan. / Cancelled. Nothing has changed.');
    if (id === 'cns:withdraw') {
      storage.consents.withdraw(userId, now());
      return update(i, 'Persetujuan ditarik. Fitur AI dihentikan untuk Anda. / Consent withdrawn. AI features are now off for you.');
    }
    const acc = /^cns:accept:([^:]+):([^:]+)$/.exec(id);
    if (acc) {
      if (acc[1] !== TERMS_VERSION || acc[2] !== PRIVACY_VERSION) {
        return update(i, 'Ketentuan sudah berubah. Jalankan /terms lagi untuk membaca versi terbaru. / The terms have changed. Run /terms again to read the latest version.');
      }
      storage.consents.accept(userId, { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, at: now() });
      return update(i, '✅ Terima kasih. Fitur AI aktif untuk Anda. / Thank you. AI features are now enabled for you.');
    }
    if (id === 'cns:delete-ask') {
      return update(i,
        '⚠️ Ini menghapus data di atas dan tidak bisa dibatalkan. Tekan Konfirmasi untuk melanjutkan. / This deletes the data above and cannot be undone. Press Confirm to continue.',
        [row(
          button('cns:delete-yes', 'Konfirmasi hapus / Confirm deletion', ButtonStyle.Danger),
          button('cns:cancel', 'Batal / Cancel', ButtonStyle.Secondary),
        )]);
    }
    if (id === 'cns:delete-yes') {
      const r = deleteUserData(userId);
      log.log(`[Privacy] data pengguna dihapus atas permintaan sendiri (consent:${r.consentRemoved}, ledger:${r.usageRemoved.ledger}, counters:${r.usageRemoved.counters})`);
      return update(i, '✅ Data Anda sudah dihapus. / Your data has been deleted.\n\nDihapus: catatan persetujuan AI, riwayat pemakaian, riwayat percakapan di memori, dan status Trusted. Tidak dihapus: log moderasi, peringatan, daftar blokir, dan catatan audit.\nDeleted: your AI consent record, usage history, in-memory conversation, and Trusted status. Not deleted: moderation logs, warnings, blocklist entries, and audit records.');
    }
    return false;
  }

  async function handle(i) {
    try {
      if (i.isButton?.() && typeof i.customId === 'string' && i.customId.startsWith('cns:')) {
        return (await handleButton(i)) !== false;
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
