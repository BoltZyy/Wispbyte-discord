'use strict';

/* =========================================================================
 * PEMERIKSA GAMBAR — murni (tanpa library gambar, tanpa decode lokal).
 * Jenis file ditentukan dari TANDA TANGAN byte, bukan ekstensi/content-type dari pengirim.
 * Dimensi dibaca dari header (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X).
 * Hanya JPEG, PNG, dan WebP yang diterima (dipakai juga oleh semua provider vision).
 * ========================================================================= */
const ALLOWED_MIMES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PIXELS = 40_000_000;

/** Mengembalikan { mime, width, height } atau null bila bukan JPEG/PNG/WebP yang headernya utuh. */
function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;

  // PNG
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a
    && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }

  // JPEG: cari segmen SOFn (kecuali DHT 0xC4, JPG 0xC8, DAC 0xCC). Dibatasi jumlah iterasinya.
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    for (let guard = 0; guard < 1024 && i + 9 < buf.length; guard++) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: 'image/jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
    return null;
  }

  // WebP (RIFF....WEBP)
  if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const kind = buf.toString('latin1', 12, 16);
    if (kind === 'VP8X') {
      return { mime: 'image/webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
    if (kind === 'VP8 ') {
      if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
      return { mime: 'image/webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (kind === 'VP8L') {
      if (buf[20] !== 0x2f) return null;
      const [b1, b2, b3, b4] = [buf[21], buf[22], buf[23], buf[24]];
      return {
        mime: 'image/webp',
        width: 1 + (((b2 & 0x3f) << 8) | b1),
        height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
      };
    }
  }
  return null;
}

/**
 * Validasi buffer hasil unduhan. { ok: true, mime, width, height, bytes } atau { ok: false, code }.
 * code: too_large | unsupported | bad_dimensions
 */
function validateImage(buf, { maxBytes, maxSide, maxPixels = MAX_PIXELS }) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return { ok: false, code: 'unsupported' };
  if (buf.length > maxBytes) return { ok: false, code: 'too_large' };
  const info = sniff(buf);
  if (!info || !ALLOWED_MIMES.includes(info.mime)) return { ok: false, code: 'unsupported' };
  const { width, height } = info;
  if (!(width >= 1 && height >= 1) || width > maxSide || height > maxSide || width * height > maxPixels) {
    return { ok: false, code: 'bad_dimensions' };
  }
  return { ok: true, mime: info.mime, width, height, bytes: buf.length };
}

module.exports = { sniff, validateImage, ALLOWED_MIMES, MAX_PIXELS };
