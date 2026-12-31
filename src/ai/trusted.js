'use strict';

/* Daftar pengguna Trusted (ID Discord global), disimpan di SQLite (_system/trusted.ids).
 * Trusted: tanpa kuota harian user/server, batas per menit lebih longgar. Tetap kena kill switch dan batas global.
 * has() gagal-ketat: kalau daftar tidak terbaca, pengguna dianggap BUKAN Trusted. */
const SYSTEM_SCOPE = '_system';
const KEY = 'trusted.ids';
const MAX_TRUSTED = 200;

function createTrusted({ storage }) {
  function read() {
    if (!storage) throw new Error('database tidak tersedia');
    const list = storage.settings.get(SYSTEM_SCOPE, KEY, []);
    if (!Array.isArray(list)) throw new Error('daftar trusted rusak');
    return list;
  }

  const has = (userId) => {
    try { return read().includes(String(userId)); } catch { return false; }
  };

  function change(userId, add, actorId) {
    const id = String(userId || '');
    if (!id) throw new TypeError('userId wajib diisi');
    return storage ? storage.db.transaction(() => {
      const list = read();
      const present = list.includes(id);
      if (add === present) return { changed: false };
      if (add && list.length >= MAX_TRUSTED) throw new RangeError(`daftar trusted penuh (maks ${MAX_TRUSTED})`);
      storage.settings.set(SYSTEM_SCOPE, KEY, add ? [...list, id] : list.filter((x) => x !== id));
      storage.audit.log({ guildId: SYSTEM_SCOPE, action: add ? 'trusted_add' : 'trusted_remove', actorId, targetId: id });
      return { changed: true };
    }) : (() => { throw new Error('database tidak tersedia'); })();
  }

  return {
    has,
    list: read,
    add: (userId, { actorId } = {}) => change(userId, true, actorId),
    remove: (userId, { actorId } = {}) => change(userId, false, actorId),
  };
}

module.exports = { createTrusted, MAX_TRUSTED };
