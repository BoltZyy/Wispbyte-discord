'use strict';

/* Repository persetujuan ketentuan. Semua fungsi melempar error bila database gagal (pemanggil gagal-tertutup). */
function createConsentRepo(db) {
  const select = db.prepare('SELECT * FROM consents WHERE user_id = ?');
  const upsert = db.prepare(`
    INSERT INTO consents (user_id, terms_version, privacy_version, age_18_confirmed, accepted_at, withdrawn_at)
    VALUES (?, ?, ?, ?, ?, NULL)
    ON CONFLICT (user_id) DO UPDATE SET terms_version = excluded.terms_version,
      privacy_version = excluded.privacy_version, age_18_confirmed = excluded.age_18_confirmed,
      accepted_at = excluded.accepted_at, withdrawn_at = NULL`);
  const withdraw = db.prepare('UPDATE consents SET withdrawn_at = ? WHERE user_id = ? AND withdrawn_at IS NULL');
  const remove = db.prepare('DELETE FROM consents WHERE user_id = ?');

  const map = (r) => r && ({
    userId: r.user_id, termsVersion: r.terms_version, privacyVersion: r.privacy_version,
    age18Confirmed: r.age_18_confirmed === 1, acceptedAt: r.accepted_at, withdrawnAt: r.withdrawn_at ?? null,
  });

  return {
    get(userId) { return map(select.get(String(userId))) ?? null; },
    accept(userId, { termsVersion, privacyVersion, at }) {
      upsert.run(String(userId), String(termsVersion), String(privacyVersion), 1, Number(at));
      return map(select.get(String(userId)));
    },
    withdraw(userId, at) { return withdraw.run(Number(at), String(userId)).changes > 0; },
    remove(userId) { return remove.run(String(userId)).changes > 0; },
  };
}

module.exports = { createConsentRepo };
