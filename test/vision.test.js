'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVision, VisionError } = require('../src/ai/vision');
const fx = require('./helpers/imageFixtures');

const SECRET = 'SECRETTOKEN123';
const URL_OK = `https://cdn.discordapp.com/attachments/1/2/foto.png?ex=${SECRET}&is=1&hm=abc`;
const att = (over = {}) => ({ url: URL_OK, size: 1000, contentType: 'image/png', name: 'foto.png', ...over });

/** Respons palsu: tubuh dikirim per potongan; pembaca bisa dicek apakah dibatalkan. */
function resp({ status = 200, headers = {}, chunks = [] } = {}) {
  const state = { cancelled: false, reads: 0 };
  const queue = [...chunks];
  return {
    state,
    status, ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
    body: { getReader: () => ({ read: async () => { state.reads++; return queue.length ? { done: false, value: queue.shift() } : { done: true }; }, cancel: async () => { state.cancelled = true; } }) },
  };
}
const vis = (fetchImpl, env = {}) => createVision({ env, fetchImpl, log: { log() {}, warn() {}, error() {} } });
const code = (p) => p.then(() => null, (e) => (e instanceof VisionError ? e.code : `BUKAN-VisionError:${e.message}`));

test('refsFromAttachments: non-gambar diabaikan; GIF/HEIC ditolak; terlalu besar ditolak; host/protokol salah ditolak', () => {
  const v = vis(async () => {});
  assert.deepEqual(v.refsFromAttachments([att({ contentType: 'application/pdf', name: 'a.pdf' }), att({ contentType: 'text/plain', name: 'a.txt' })]), []);
  assert.equal(v.refsFromAttachments([att()]).length, 1);
  assert.throws(() => v.refsFromAttachments([att({ contentType: 'image/gif', name: 'a.gif' })]), (e) => e.code === 'unsupported');
  assert.throws(() => v.refsFromAttachments([att({ contentType: 'image/heic', name: 'a.heic' })]), (e) => e.code === 'unsupported');
  assert.throws(() => v.refsFromAttachments([att({ size: 5 * 1024 * 1024 })]), (e) => e.code === 'too_large');
  for (const url of ['http://cdn.discordapp.com/a.png', 'https://evil.example.com/a.png', 'https://cdn.discordapp.com.evil.com/a.png',
    'https://user:pw@cdn.discordapp.com/a.png', 'https://cdn.discordapp.com:8443/a.png', 'ftp://cdn.discordapp.com/a.png', 'bukan url']) {
    assert.throws(() => v.refsFromAttachments([att({ url })]), (e) => e.code === 'blocked_host', url);
  }
});

test('refsFromAttachments: tanpa content-type, jenis ditebak dari ekstensi hanya untuk JPEG/PNG/WebP', () => {
  const v = vis(async () => {});
  assert.equal(v.refsFromAttachments([att({ contentType: null, name: 'x.JPG' })]).length, 1);
  assert.throws(() => v.refsFromAttachments([att({ contentType: null, name: 'x.bmp' })]), (e) => e.code === 'unsupported');
});

test('combine: maksimal 3 gambar dan total ukuran terdeklarasi dibatasi', () => {
  const v = vis(async () => {});
  const one = v.refsFromAttachments([att()]);
  assert.equal(v.combine(one, one, one).length, 3);
  assert.throws(() => v.combine(one, one, one, one), (e) => e.code === 'too_many');
  const big = v.refsFromAttachments([att({ size: 3 * 1024 * 1024 })]);
  assert.throws(() => v.combine(big, big, big), (e) => e.code === 'too_large');
});

test('download: sukses; fetch dipanggil dengan https, redirect manual, dan sinyal timeout', async () => {
  let call;
  const v = vis(async (url, opts) => { call = { url, opts }; return resp({ chunks: [fx.png(10, 10)] }); });
  const buf = await v.download(URL_OK, 4096);
  assert.equal(buf.length, 33);
  assert.equal(new URL(call.url).protocol, 'https:');
  assert.equal(call.opts.redirect, 'manual');
  assert.ok(call.opts.signal);
});

test('download: redirect (301/302/307) TIDAK diikuti, dan status non-2xx ditolak', async () => {
  for (const status of [301, 302, 307, 308]) {
    assert.equal(await code(vis(async () => resp({ status, headers: { location: 'https://evil.example.com/x' } })).download(URL_OK, 4096)), 'download_failed');
  }
  assert.equal(await code(vis(async () => resp({ status: 404 })).download(URL_OK, 4096)), 'download_failed');
  assert.equal(await code(vis(async () => resp({ status: 500 })).download(URL_OK, 4096)), 'download_failed');
});

test('download: content-length terlalu besar ditolak SEBELUM membaca isi', async () => {
  const r = resp({ headers: { 'content-length': '99999999' }, chunks: [Buffer.alloc(10)] });
  assert.equal(await code(vis(async () => r).download(URL_OK, 4096)), 'too_large');
  assert.equal(r.state.reads, 0);
});

test('download: tanpa/palsu content-length, batas dihitung dari byte yang diterima dan pembaca dibatalkan', async () => {
  const r = resp({ headers: { 'content-length': '10' }, chunks: [Buffer.alloc(3000), Buffer.alloc(3000), Buffer.alloc(3000)] });
  assert.equal(await code(vis(async () => r).download(URL_OK, 4096)), 'too_large');
  assert.equal(r.state.cancelled, true);
  assert.ok(r.state.reads <= 2, 'berhenti segera setelah melewati batas');
});

test('download: timeout membatalkan permintaan yang menggantung', async () => {
  const v = vis((url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))), { VISION_DOWNLOAD_TIMEOUT_MS: '40' });
  assert.equal(await code(v.download(URL_OK, 4096)), 'timeout');
});

test('download: error jaringan menjadi pesan umum; URL bertanda tangan TIDAK bocor di error', async () => {
  const v = vis(async (url) => { throw new TypeError(`fetch failed ${url}`); });
  const err = await v.download(URL_OK, 4096).catch((e) => e);
  assert.equal(err.code, 'download_failed');
  assert.ok(!String(err.message).includes(SECRET));
  assert.ok(!String(err.userMessage).includes(SECRET));
  assert.ok(!String(err.stack).includes(SECRET));
});

test('download: host/skema terlarang ditolak tanpa memanggil fetch', async () => {
  let called = false;
  const v = vis(async () => { called = true; return resp(); });
  assert.equal(await code(v.download('https://evil.example.com/a.png', 4096)), 'blocked_host');
  assert.equal(await code(v.download('http://cdn.discordapp.com/a.png', 4096)), 'blocked_host');
  assert.equal(called, false);
});

test('load: gambar valid dikembalikan dengan mime dari TANDA TANGAN; berkas teks berekstensi .png ditolak', async () => {
  const ok = await vis(async () => resp({ chunks: [fx.jpeg(300, 200)] })).load([{ url: URL_OK, declaredBytes: 0 }]);
  assert.equal(ok[0].mimeType, 'image/jpeg', 'nama .png tapi isinya JPEG -> mime JPEG');
  assert.equal(ok[0].width, 300);
  assert.equal(await code(vis(async () => resp({ chunks: [Buffer.from('ini cuma teks biasa'.padEnd(50))] })).load([{ url: URL_OK }])), 'unsupported');
  assert.equal(await code(vis(async () => resp({ chunks: [fx.png(9000, 10)] })).load([{ url: URL_OK }])), 'bad_dimensions');
});

test('load: total byte nyata dibatasi walau tiap gambar kecil; konkurensi dibatasi dan dilepas kembali', async () => {
  const big = fx.png(10, 10, 3 * 1024 * 1024);
  const v = vis(async () => resp({ chunks: [big] }), { VISION_MAX_TOTAL_BYTES: String(5 * 1024 * 1024) });
  assert.equal(await code(v.load([{ url: URL_OK }, { url: URL_OK }])), 'too_large');
  assert.equal(v.inFlight(), 0, 'slot dilepas walau gagal');

  let release;
  const gate = new Promise((r) => { release = r; });
  const v2 = vis(async () => { await gate; return resp({ chunks: [fx.png(10, 10)] }); }, { VISION_MAX_CONCURRENT: '1' });
  const first = v2.load([{ url: URL_OK }]);
  assert.equal(await code(v2.load([{ url: URL_OK }])), 'busy');
  release();
  assert.equal((await first).length, 1);
  assert.equal(v2.inFlight(), 0);
  assert.equal((await v2.load([{ url: URL_OK }])).length, 1, 'bisa lagi setelah slot lepas');
});
