'use strict';
/* Bentuk payload gambar per provider, dan jalur teks TIDAK berubah. SDK diganti tiruan. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const rec = { gemini: [], groq: [], openai: [] };
const orig = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@google/genai') {
    return { GoogleGenAI: class { constructor() { this.models = { generateContent: async (req) => { rec.gemini.push(req); return { text: 'ok' }; } }; } } };
  }
  if (request === 'groq-sdk') {
    return class { constructor() { this.chat = { completions: { create: async (req) => { rec.groq.push(req); return { choices: [{ message: { content: 'ok' } }] }; } } }; } };
  }
  if (request === 'openai') {
    return class { constructor() { this.chat = { completions: { create: async (req) => { rec.openai.push(req); return { choices: [{ message: { content: 'ok' } }] }; } } }; } };
  }
  return orig.call(this, request, ...rest);
};
// Interceptor sengaja dibiarkan aktif: provider me-require SDK-nya saat dibuat (lazy). Satu proses per file tes.
const { createGeminiProvider, createGroqProvider, createOpenRouterProvider } = require('../src/ai/providers');

const IMG = { mimeType: 'image/png', data: Buffer.from('PNGBYTES'), bytes: 8 };
const B64 = Buffer.from('PNGBYTES').toString('base64');

test('Gemini: gambar menjadi inlineData base64 setelah teks, di giliran user terakhir', async () => {
  rec.gemini.length = 0;
  await createGeminiProvider({ id: 'g', apiKey: 'K' }).generateReply('SYS', [{ role: 'user', content: 'a' }], 'lihat', 'gemini-3.6-flash', { images: [IMG] });
  const last = rec.gemini[0].contents.at(-1);
  assert.deepEqual(last, { role: 'user', parts: [{ text: 'lihat' }, { inlineData: { mimeType: 'image/png', data: B64 } }] });
  assert.equal(rec.gemini[0].contents.length, 2, 'riwayat tetap teks saja');
});

test('Groq dan OpenRouter: content berupa array text + image_url data URI; riwayat tetap teks', async () => {
  rec.groq.length = 0; rec.openai.length = 0;
  await createGroqProvider({ id: 'q', apiKey: 'K' }).generateReply('SYS', [{ role: 'user', content: 'a' }], 'lihat', 'qwen/qwen3.8-27b', { images: [IMG, IMG] });
  await createOpenRouterProvider({ id: 'o', apiKey: 'K' }).generateReply('SYS', [], 'lihat', 'openrouter/free', { images: [IMG] });
  const gLast = rec.groq[0].messages.at(-1);
  assert.equal(gLast.role, 'user');
  assert.deepEqual(gLast.content[0], { type: 'text', text: 'lihat' });
  assert.deepEqual(gLast.content.slice(1), Array(2).fill({ type: 'image_url', image_url: { url: `data:image/png;base64,${B64}` } }));
  assert.equal(rec.groq[0].messages[1].content, 'a');
  assert.equal(rec.openai[0].messages.at(-1).content.length, 2);
});

test('tanpa gambar: payload PERSIS seperti sebelum Vision (content string, parts hanya teks)', async () => {
  rec.gemini.length = 0; rec.groq.length = 0; rec.openai.length = 0;
  await createGeminiProvider({ id: 'g', apiKey: 'K' }).generateReply('S', [], 'halo', 'gemini-3.6-flash', {});
  await createGroqProvider({ id: 'q', apiKey: 'K' }).generateReply('S', [], 'halo', 'openai/gpt-oss-20b', { images: [] });
  await createOpenRouterProvider({ id: 'o', apiKey: 'K' }).generateReply('S', [], 'halo', 'openrouter/free');
  assert.deepEqual(rec.gemini[0].contents, [{ role: 'user', parts: [{ text: 'halo' }] }]);
  assert.equal(rec.groq[0].messages.at(-1).content, 'halo');
  assert.equal(rec.openai[0].messages.at(-1).content, 'halo');
});
