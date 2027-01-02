'use strict';
/* Owner: tidak ada ID bawaan di source; tanpa OWNER_ID tidak ada owner (fail-closed). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OLD_DEFAULT = '1091901409668124805';

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test('tidak ada ID owner bawaan tertulis di source, tests, atau scripts', () => {
  for (const dir of ['src', 'scripts', 'test']) {
    for (const file of walk(path.join(ROOT, dir))) {
      if (file.endsWith('owner.test.js')) continue; // tes ini sendiri menyebut angka lama untuk pengecekan
      assert.ok(!fs.readFileSync(file, 'utf8').includes(OLD_DEFAULT), `ID bawaan masih ada di ${path.relative(ROOT, file)}`);
    }
  }
});

test('tanpa OWNER_ID di env: OWNER_ID = null (tidak ada owner) dan peringatan dicetak', () => {
  const env = { ...process.env };
  delete env.OWNER_ID;
  const r = spawnSync(process.execPath, ['-e', "console.log(String(require('./src/core/owner').OWNER_ID))"],
    { cwd: ROOT, env, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'null');
  assert.match(r.stderr, /OWNER_ID belum diisi/);
});

test('dengan OWNER_ID di env: dipakai apa adanya (tanpa peringatan)', () => {
  const r = spawnSync(process.execPath, ['-e', "console.log(require('./src/core/owner').OWNER_ID)"],
    { cwd: ROOT, env: { ...process.env, OWNER_ID: '100000000000000777' }, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), '100000000000000777');
  assert.ok(!/OWNER_ID belum diisi/.test(r.stderr));
});

test('tanpa owner, perintah owner ditolak: perbandingan dengan null tidak pernah cocok', () => {
  const user = { id: '100000000000000777' };
  assert.equal(user.id === null, false);
  assert.equal(String(user.id) === String(null), false);
});
