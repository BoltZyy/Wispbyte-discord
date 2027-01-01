'use strict';

/* =========================================================================
 * VISION — pengumpulan dan pengunduhan gambar yang AMAN (tanpa dependensi discord.js).
 *  - Hanya https ke cdn.discordapp.com / media.discordapp.net, tanpa redirect, tanpa kredensial di URL.
 *  - Timeout, batas byte dihitung saat streaming (bukan percaya header), tidak menulis ke disk.
 *  - Jenis file dari tanda tangan byte; dimensi dari header.
 *  - Batas konkurensi global (RAM Wispbyte kecil): kelebihan ditolak, bukan diantre.
 *  - URL bertanda tangan dan isi gambar TIDAK PERNAH dicatat di log atau pesan error.
 * ========================================================================= */
const { validateImage } = require('./images');

const ALLOWED_HOSTS = Object.freeze(new Set(['cdn.discordapp.com', 'media.discordapp.net']));
const MB = 1024 * 1024;
const DECLARED_OK = new Set(['image/jpeg', 'image/png', 'image/webp']);
const EXT_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const IMAGEISH_EXT = /\.(jpe?g|png|webp|gif|heic|heif|bmp|tiff?|avif|svg)$/i;

class VisionError extends Error {
  constructor(code, userMessage) {
    super(code);
    this.name = 'VisionError';
    this.code = code;
    this.userMessage = userMessage;
  }
}

function intFromEnv(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function createVision({ env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), log = console } = {}) {
  const limits = Object.freeze({
    maxImages: Math.min(intFromEnv(env.VISION_MAX_IMAGES, 3), 3), // 3 = batas terendah provider (Groq)
    maxImageBytes: intFromEnv(env.VISION_MAX_IMAGE_BYTES, 4 * MB),
    maxTotalBytes: intFromEnv(env.VISION_MAX_TOTAL_BYTES, 8 * MB),
    maxSide: intFromEnv(env.VISION_MAX_SIDE, 8192),
    timeoutMs: intFromEnv(env.VISION_DOWNLOAD_TIMEOUT_MS, 10_000),
    maxConcurrent: intFromEnv(env.VISION_MAX_CONCURRENT, 2),
  });
  const mb = (n) => Math.round((n / MB) * 10) / 10;
  const MSG = {
    too_many: `🖼️ Maksimal ${limits.maxImages} gambar per pertanyaan.`,
    unsupported: '🖼️ Format gambar tidak didukung. Gunakan JPEG, PNG, atau WebP.',
    too_large: `🖼️ Gambar terlalu besar (maks ${mb(limits.maxImageBytes)} MB per gambar, ${mb(limits.maxTotalBytes)} MB total).`,
    bad_dimensions: `🖼️ Resolusi gambar di luar batas (maks ${limits.maxSide} piksel per sisi).`,
    download_failed: '🖼️ Gagal mengambil gambar dari Discord. Coba kirim ulang.',
    timeout: '🖼️ Pengambilan gambar terlalu lama. Coba kirim ulang.',
    blocked_host: '🖼️ Sumber gambar tidak diizinkan.',
    busy: '🖼️ Sedang banyak permintaan gambar. Coba lagi sebentar ya.',
    no_model: '🖼️ Tidak ada model yang bisa memproses gambar sebesar itu saat ini.',
  };
  const fail = (code) => new VisionError(code, MSG[code]);
  let inFlight = 0;

  function assertAllowedUrl(url) {
    let u;
    try { u = new URL(String(url)); } catch { throw fail('blocked_host'); }
    if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname) || u.username || u.password || (u.port && u.port !== '443')) {
      throw fail('blocked_host');
    }
    return u;
  }

  /**
   * Mengubah daftar lampiran (objek mirip Attachment: url, size, contentType, name) menjadi referensi gambar.
   * Lampiran non-gambar diabaikan. Melempar VisionError untuk gambar yang tidak boleh diproses.
   */
  function refsFromAttachments(attachments) {
    const refs = [];
    for (const a of attachments || []) {
      if (!a) continue;
      const declared = String(a.contentType || '').split(';')[0].trim().toLowerCase();
      const ext = String(a.name || '').split('.').pop().toLowerCase();
      const looksImage = declared.startsWith('image/') || IMAGEISH_EXT.test(String(a.name || ''));
      if (!looksImage) continue;
      const mime = declared || EXT_MIME[ext] || '';
      if (!DECLARED_OK.has(mime)) throw fail('unsupported');
      if (Number(a.size) > limits.maxImageBytes) throw fail('too_large');
      assertAllowedUrl(a.url);
      refs.push({ url: String(a.url), declaredBytes: Number(a.size) || 0 });
    }
    return refs;
  }

  /** Menggabungkan gambar pesan pemicu dan pesan yang di-reply; memeriksa batas jumlah dan total. */
  function combine(...groups) {
    const refs = groups.flat();
    if (refs.length > limits.maxImages) throw fail('too_many');
    if (refs.reduce((s, r) => s + r.declaredBytes, 0) > limits.maxTotalBytes) throw fail('too_large');
    return refs;
  }

  async function download(url, maxBytes) {
    const u = assertAllowedUrl(url);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), limits.timeoutMs);
    try {
      const res = await fetchImpl(u.href, { redirect: 'manual', signal: ctrl.signal, headers: { accept: 'image/*' } });
      if (res.status >= 300 && res.status < 400) throw fail('download_failed'); // redirect TIDAK diikuti
      if (!res.ok) throw fail('download_failed');
      const declared = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) throw fail('too_large');
      const reader = res.body?.getReader?.();
      if (!reader) throw fail('download_failed');
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) { // batas dihitung dari byte yang benar-benar diterima
          await reader.cancel().catch(() => {});
          ctrl.abort();
          throw fail('too_large');
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks, size);
    } catch (err) {
      if (err instanceof VisionError) throw err;
      throw fail(ctrl.signal.aborted ? 'timeout' : 'download_failed'); // pesan asli (bisa memuat URL) dibuang
    } finally {
      clearTimeout(timer);
    }
  }

  /** Mengunduh + memvalidasi semua referensi. Mengembalikan [{ mimeType, data, width, height, bytes }]. */
  async function load(refs) {
    if (inFlight >= limits.maxConcurrent) throw fail('busy');
    inFlight += 1;
    try {
      const images = [];
      let total = 0;
      for (const ref of refs) {
        const buf = await download(ref.url, Math.min(limits.maxImageBytes, limits.maxTotalBytes - total));
        const v = validateImage(buf, { maxBytes: limits.maxImageBytes, maxSide: limits.maxSide });
        if (!v.ok) throw fail(v.code);
        total += v.bytes;
        if (total > limits.maxTotalBytes) throw fail('too_large');
        images.push({ mimeType: v.mime, data: buf, width: v.width, height: v.height, bytes: v.bytes });
      }
      return images;
    } finally {
      inFlight -= 1;
    }
  }

  return { limits, refsFromAttachments, combine, load, download, assertAllowedUrl, inFlight: () => inFlight, MSG };
}

module.exports = { createVision, VisionError, ALLOWED_HOSTS };
