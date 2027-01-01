'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sniff, validateImage } = require('../src/ai/images');
const fx = require('./helpers/imageFixtures');

const LIM = { maxBytes: 4 * 1024 * 1024, maxSide: 8192 };

test('sniff: dimensi PNG, JPEG, dan ketiga jenis WebP terbaca dari header', () => {
  assert.deepEqual(sniff(fx.png(640, 480)), { mime: 'image/png', width: 640, height: 480 });
  assert.deepEqual(sniff(fx.jpeg(1920, 1080)), { mime: 'image/jpeg', width: 1920, height: 1080 });
  assert.deepEqual(sniff(fx.webpVp8x(800, 600)), { mime: 'image/webp', width: 800, height: 600 });
  assert.deepEqual(sniff(fx.webpLossy(321, 123)), { mime: 'image/webp', width: 321, height: 123 });
  assert.deepEqual(sniff(fx.webpLossless(4000, 3000)), { mime: 'image/webp', width: 4000, height: 3000 });
});

test('sniff: berkas teks, GIF, HTML, dan SVG dengan nama .png TIDAK dikenali (tanda tangan, bukan ekstensi)', () => {
  assert.equal(sniff(Buffer.from('ini bukan gambar sama sekali, hanya teks biasa')), null);
  assert.equal(sniff(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30)])), null);
  assert.equal(sniff(Buffer.from('<html><body>hai</body></html>'.padEnd(40))), null);
  assert.equal(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
});

test('sniff: header terpotong atau rusak tidak melempar error', () => {
  assert.equal(sniff(Buffer.alloc(0)), null);
  assert.equal(sniff(fx.png(10, 10).subarray(0, 20)), null);
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11])), null);
  assert.equal(sniff(fx.webpVp8x(10, 10).subarray(0, 26)), null);
  assert.equal(sniff('bukan buffer'), null);
});

test('sniff: JPEG dengan segmen aneh tidak membuat loop tak berujung', () => {
  const evil = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(Array(3000).fill(0xff))]);
  assert.equal(sniff(evil), null);
});

test('validateImage: diterima hanya JPEG/PNG/WebP dalam batas; alasan penolakan jelas', () => {
  assert.equal(validateImage(fx.png(100, 100), LIM).ok, true);
  assert.equal(validateImage(fx.jpeg(100, 100), LIM).mime, 'image/jpeg');
  assert.equal(validateImage(Buffer.from('teks'.padEnd(40)), LIM).code, 'unsupported');
  assert.equal(validateImage(Buffer.alloc(0), LIM).code, 'unsupported');
  assert.equal(validateImage(fx.png(100, 100, 5 * 1024 * 1024), LIM).code, 'too_large');
  assert.equal(validateImage(fx.png(9000, 100), LIM).code, 'bad_dimensions');
  assert.equal(validateImage(fx.png(0, 100), LIM).code, 'bad_dimensions');
  assert.equal(validateImage(fx.png(8000, 8000), LIM).code, 'bad_dimensions', 'terlalu banyak piksel (bom dekompresi)');
});
