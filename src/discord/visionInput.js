'use strict';

/* Mengambil DAFTAR lampiran dari pesan pemicu dan dari pesan yang di-reply. Tidak mengunduh apa pun
 * (pengunduhan aman ada di src/ai/vision.js dan baru berjalan setelah kuota dipesan). */
const REPLY_FETCH_TIMEOUT_MS = 5000;

function triggerAttachments(message) {
  return message.attachments?.values ? [...message.attachments.values()] : [];
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Lampiran dari pesan yang di-reply (milik siapa pun), HANYA dari channel dan server yang sama.
 * Gagal mengambil / dihapus / lintas channel = daftar kosong (alur teks tetap jalan).
 */
async function referencedAttachments(message, log = console) {
  const ref = message.reference;
  if (!ref?.messageId) return [];
  if (ref.channelId && ref.channelId !== message.channelId) return [];
  if (ref.guildId && message.guildId && ref.guildId !== message.guildId) return [];
  try {
    const replied = await withTimeout(message.channel.messages.fetch(ref.messageId), REPLY_FETCH_TIMEOUT_MS);
    return replied?.attachments?.values ? [...replied.attachments.values()] : [];
  } catch (err) {
    log.warn(`[Vision] Gagal mengambil pesan yang di-reply: ${err.message}`);
    return [];
  }
}

module.exports = { triggerAttachments, referencedAttachments, REPLY_FETCH_TIMEOUT_MS };
