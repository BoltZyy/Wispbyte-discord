'use strict';

/* Pemberitahuan kuota habis. Prefix/mention tidak punya balasan ephemeral, jadi: DM dulu;
 * kalau DM gagal, balasan publik singkat tanpa menampilkan pemakaian siapa pun.
 * Pemberitahuan penuh hanya sekali per pengguna per alasan dalam 10 menit; sisanya cukup reaksi ⚠️. */
const { TtlStore } = require('../core/ttlStore');

const COOLDOWN_MS = 10 * 60 * 1000;
const RESET_TEXT = 'Jatah direset setiap hari pukul 00:00 UTC (07:00 WIB).';
const SHORT = '⚠️ Batas AI harian tercapai. Coba lagi setelah reset 00:00 UTC (07:00 WIB).';
const SHORT_DB = '⚠️ Layanan AI sementara tidak tersedia. Coba lagi nanti.';

function safeUrl(url) {
  return typeof url === 'string' && /^https?:\/\/\S+$/.test(url.trim()) ? url.trim() : null;
}

function createQuotaNotifier({ repoUrl = process.env.REPO_URL, now = Date.now } = {}) {
  const seen = new TtlStore({ now, maxEntries: 5000 });
  const url = safeUrl(repoUrl);

  function text(reason, { weight = 1 } = {}) {
    if (reason === 'db') return SHORT_DB;
    if (reason === 'global') {
      return `⚠️ **Layanan AI mencapai batas harian**\n\nTotal pemakaian AI bot hari ini sudah mencapai batas pengaman. ${RESET_TEXT}`;
    }
    const subject = reason === 'guild' ? 'Jatah AI harian server ini' : 'Jatah AI gratis Ovelia untukmu hari ini';
    const title = reason === 'guild' ? 'Batas AI harian server tercapai' : 'Batas AI harian tercapai';
    return [
      `⚠️ **${title}**`,
      '',
      `${subject} sudah habis. Bot publik memakai sumber daya API yang dibiayai developernya, jadi pemakaian dibatasi agar layanan tetap tersedia untuk semua orang.`,
      '',
      ...(weight > 1 ? [`Permintaan bergambar memakai ${weight} slot jatah, jadi sisa jatahmu mungkin belum cukup.`, ''] : []),
      'Ingin batas lebih longgar? Kamu bisa fork repositori Ovelia, host sendiri, dan pakai API key milikmu. Instance sendiri memakai kuota dan tagihan provider-mu sendiri.' + (url ? `\nRepositori: ${url}` : ''),
      '',
      RESET_TEXT,
    ].join('\n');
  }

  /** Mengembalikan 'dm' | 'public' | 'reacted'. Tidak pernah melempar. */
  async function notify(message, reason, opts = {}) {
    const key = `${message.author.id}:${reason}`;
    if (seen.get(key)) {
      await message.react?.('⚠️').catch(() => {});
      return 'reacted';
    }
    seen.set(key, 1, COOLDOWN_MS);
    try {
      await message.author.send(text(reason, opts));
      return 'dm';
    } catch { /* DM tertutup: lanjut ke balasan singkat */ }
    await message.reply(reason === 'db' ? SHORT_DB : SHORT).catch(() => {});
    return 'public';
  }

  return { notify, text };
}

module.exports = { createQuotaNotifier };
