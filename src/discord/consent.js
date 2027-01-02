'use strict';

/* =========================================================================
 * /terms dan /privacy — persetujuan ketentuan untuk fitur AI, dan penghapusan data pengguna.
 *  - Tampilan: satu embed. Bagian Bahasa Indonesia dulu, garis pemisah, lalu English.
 *  - Tombol ephemeral: hanya pengguna yang memanggil perintah yang bisa menekannya.
 *  - Tombol menerima versi ketentuan di customId; versi yang sudah berubah ditolak (harus baca ulang).
 *  - Isi teks HARUS sesuai perilaku kode (lihat deleteUserData, policy.consentStatus, createConsent).
 * ========================================================================= */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const { TERMS_VERSION, PRIVACY_VERSION, TERMS_URL, PRIVACY_URL } = require('../core/legal');

const DIVIDER = '━━━━━━━━━━━━━━━━━━━━';

const TERMS_ID = [
  'Sebelum menggunakan fitur AI Ovelia, harap baca dan setujui Ketentuan Penggunaan terlebih dahulu.',
  '',
  'Fitur AI mengirimkan teks pertanyaan dan gambar (jika ada) kepada penyedia AI pihak ketiga, termasuk Google Gemini melalui layanan gratisnya. Konten yang dikirim melalui layanan tersebut dapat digunakan untuk meningkatkan produk Google dan mungkin ditinjau oleh manusia.',
  '',
  'Jangan kirim informasi sensitif, rahasia, atau data pribadi milik orang lain.',
  '',
  'Fitur AI hanya ditujukan bagi pengguna berusia 18 tahun ke atas. Pernyataan usia ini berdasarkan pengakuan pengguna dan tidak diverifikasi oleh bot.',
  '',
  'Anda dapat menarik persetujuan kapan saja melalui "/terms". Setelah persetujuan ditarik, akses ke fitur AI akan dihentikan.',
].join('\n');

const TERMS_EN = [
  'Before using Ovelia\'s AI features, please read and accept the Terms of Use.',
  '',
  'AI features send your question text and any attached images to third-party AI providers, including Google Gemini through its free service. Content sent through that service may be used to improve Google products and may be reviewed by humans.',
  '',
  'Do not send sensitive, confidential, or other people\'s personal information.',
  '',
  'AI features are intended only for users aged 18 or older. This age requirement is based on self-declaration and is not verified by the bot.',
  '',
  'You can withdraw your consent at any time using "/terms". Once consent is withdrawn, access to AI features will be disabled.',
].join('\n');

const PRIVACY_ID = [
  'Anda dapat meminta penghapusan data pribadi melalui fitur penghapusan data Ovelia.',
  '',
  'Data yang dapat dihapus:',
  '- Catatan persetujuan penggunaan AI.',
  '- Riwayat pemakaian.',
  '- Riwayat percakapan sementara dalam memori bot.',
  '- Status Trusted (akses khusus yang diberikan operator).',
  '',
  'Data yang tidak ikut dihapus:',
  '- Log moderasi.',
  '- Catatan peringatan.',
  '- Daftar blokir.',
  '- Catatan audit.',
  '',
  'Data tersebut tetap disimpan untuk kebutuhan keamanan dan pengelolaan server, serta mungkin memuat ID Discord Anda.',
  '',
  'Perlu diketahui: Data yang sudah dikirim ke penyedia AI pihak ketiga tidak dapat dihapus oleh Ovelia. Permintaan penghapusan harus diajukan langsung kepada penyedia terkait.',
].join('\n');

const PRIVACY_EN = [
  'You can request deletion of your personal data through Ovelia\'s data deletion feature.',
  '',
  'Data that can be deleted:',
  '- Your AI usage consent record.',
  '- Your usage history.',
  '- Temporary conversation history stored in the bot\'s memory.',
  '- Trusted status (special access granted by the operator).',
  '',
  'Data that will not be deleted:',
  '- Moderation logs.',
  '- Warning records.',
  '- Blocklist entries.',
  '- Audit records.',
  '',
  'This data is retained for security and server management purposes and may contain your Discord ID.',
  '',
  'Please note: Data already sent to third-party AI providers cannot be deleted by Ovelia. Deletion requests must be submitted directly to the relevant provider.',
].join('\n');

const STATUS_ID = {
  none: 'Status: Belum menyetujui.',
  withdrawn: 'Status: Persetujuan ditarik.',
  outdated: 'Status: Ketentuan berubah, perlu disetujui ulang.',
  ok: `Status: Sudah menyetujui (versi ${TERMS_VERSION}).`,
};
const STATUS_EN = {
  none: 'Status: Not yet accepted.',
  withdrawn: 'Status: Consent withdrawn.',
  outdated: 'Status: Terms changed, please accept again.',
  ok: `Status: Accepted (version ${TERMS_VERSION}).`,
};

function buildConsentCommandList() {
  return [
    new SlashCommandBuilder().setName('terms').setDescription('Read and manage your consent to the Ovelia AI terms'),
    new SlashCommandBuilder().setName('privacy').setDescription('View the privacy summary and delete your data'),
  ].map((c) => c.toJSON());
}

/** Satu embed: bagian Indonesia, garis pemisah, lalu English. Link dokumen di tiap bagian. */
function bilingualEmbed({ title, footer, idBody, enBody, idLink, enLink, idExtra = '', enExtra = '' }) {
  const description = [
    '🇮🇩 **Bahasa Indonesia**', '',
    idBody, '',
    idExtra,
    idLink,
    '',
    DIVIDER,
    '',
    '🇬🇧 **English**', '',
    enBody, '',
    enExtra,
    enLink,
  ].join('\n').replace(/\n{3,}/g, '\n\n');
  return new EmbedBuilder().setTitle(title).setDescription(description).setFooter({ text: footer });
}

function createConsent({ storage, usage, conversations, trusted, log = console, now = Date.now }) {
  const reply = (i, payload) => (i.deferred || i.replied
    ? i.editReply({ ...payload, allowedMentions: { parse: [] } })
    : i.reply({ ...payload, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }));
  const update = (i, payload) => i.update({ components: [], ...payload, allowedMentions: { parse: [] } });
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
    const s = statusOf(userId);
    const embed = bilingualEmbed({
      title: '📜 Ketentuan Ovelia / Ovelia Terms',
      footer: `Versi / Version: ${TERMS_VERSION}`,
      idBody: `${TERMS_ID}\n\n${STATUS_ID[s]}`,
      enBody: `${TERMS_EN}\n\n${STATUS_EN[s]}`,
      idLink: `📖 Dokumen lengkap: [Baca Terms of Use](${TERMS_URL}).`,
      enLink: `📖 Full document: [Read the Terms of Use](${TERMS_URL}).`,
    });
    const components = s === 'ok'
      ? [row(button('cns:withdraw', 'Tarik persetujuan / Withdraw consent', ButtonStyle.Danger))]
      : [row(
        button(`cns:accept:${TERMS_VERSION}:${PRIVACY_VERSION}`, 'Saya setuju dan berusia 18+ / I agree and I\'m 18+', ButtonStyle.Success),
        button('cns:cancel', 'Batal / Cancel', ButtonStyle.Secondary),
      )];
    return { embeds: [embed], components };
  }

  function privacyView() {
    const embed = bilingualEmbed({
      title: '🔒 Privasi Ovelia / Ovelia Privacy',
      footer: 'Versi / Version: 2 Januari 2027 / 2 January 2027',
      idBody: PRIVACY_ID,
      enBody: PRIVACY_EN,
      idLink: `📖 Dokumen lengkap: [Baca Privacy Policy](${PRIVACY_URL}).`,
      enLink: `📖 Full document: [Read the Privacy Policy](${PRIVACY_URL}).`,
    });
    return { embeds: [embed], components: [row(button('cns:delete-ask', 'Hapus data saya / Delete my data', ButtonStyle.Danger))] };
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
    return reply(i, v);
  }

  async function handleButton(i) {
    const userId = String(i.user.id);
    const id = i.customId;
    if (id === 'cns:cancel') return update(i, { content: 'Dibatalkan. Tidak ada perubahan. / Cancelled. Nothing has changed.' });
    if (id === 'cns:withdraw') {
      storage.consents.withdraw(userId, now());
      return update(i, { content: 'Persetujuan ditarik. Fitur AI dihentikan untuk Anda. / Consent withdrawn. AI features are now off for you.' });
    }
    const acc = /^cns:accept:([^:]+):([^:]+)$/.exec(id);
    if (acc) {
      if (acc[1] !== TERMS_VERSION || acc[2] !== PRIVACY_VERSION) {
        return update(i, { content: 'Ketentuan sudah berubah. Jalankan /terms lagi untuk membaca versi terbaru. / The terms have changed. Run /terms again to read the latest version.' });
      }
      storage.consents.accept(userId, { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, at: now() });
      return update(i, { content: '✅ Terima kasih. Fitur AI aktif untuk Anda. / Thank you. AI features are now enabled for you.' });
    }
    if (id === 'cns:delete-ask') {
      return update(i, {
        content: '⚠️ Ini menghapus data di atas dan tidak bisa dibatalkan. Tekan Konfirmasi untuk melanjutkan. / This deletes the data above and cannot be undone. Press Confirm to continue.',
        components: [row(
          button('cns:delete-yes', 'Konfirmasi hapus / Confirm deletion', ButtonStyle.Danger),
          button('cns:cancel', 'Batal / Cancel', ButtonStyle.Secondary),
        )],
      });
    }
    if (id === 'cns:delete-yes') {
      const r = deleteUserData(userId);
      log.log(`[Privacy] data pengguna dihapus atas permintaan sendiri (consent:${r.consentRemoved}, ledger:${r.usageRemoved.ledger}, counters:${r.usageRemoved.counters})`);
      return update(i, { content: '✅ Data Anda sudah dihapus. / Your data has been deleted.\n\nDihapus: catatan persetujuan AI, riwayat pemakaian, riwayat percakapan di memori, dan status Trusted. Tidak dihapus: log moderasi, peringatan, daftar blokir, dan catatan audit.\nDeleted: your AI consent record, usage history, in-memory conversation, and Trusted status. Not deleted: moderation logs, warnings, blocklist entries, and audit records.' });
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
