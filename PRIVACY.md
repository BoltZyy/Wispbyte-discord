# Privacy Policy / Kebijakan Privasi

**Ovelia Project — operated by BoltZyy.** Last updated: 2 January 2027 (commit 5580361).
Contact / Kontak: Discord **@boltz4_v** (DM).

> This policy describes the instance operated by BoltZyy only. It does not apply to forks or other instances.
> Kebijakan ini hanya menjelaskan instance yang dioperasikan BoltZyy. Tidak berlaku untuk fork atau instance lain.
> Disusun secara mandiri, bukan nasihat hukum.

---

## English

**1. What data is processed**
- **Discord IDs** (user, server, channel, message) to recognise users, enforce limits, and reply.
- **Message content** sent to the bot (commands, mentions, or questions), so the bot can answer or moderate.
- **Images** you attach to an AI question, only in servers where Vision is enabled.
- **The message you reply to** when you ask the bot, for context.
- **Usage counters** per user and per server, for quotas.
- **Moderation and verification data**: warnings, moderation logs, and verification records. Verification answers are stored as a hash, not as plain text.
- **Consent record** (only if you use AI features): your user ID, the version of these terms and the privacy policy, the time you accepted, your statement that you are 18 or older, and the time you withdrew, if you did.
- **Server settings and access lists**: channels, rules, welcome messages, server authorisation status, and lists of trusted and blocked user IDs.

**Not stored on disk:** the content of AI conversations. Conversation history is kept in memory only, for up to 30 minutes of inactivity, with at most the last six exchanges.

**2. Where data goes (important)**
AI features send your question text, and any images, to third-party AI providers:
- **Google Gemini API, free tier.** Google's terms say that content sent to the free tier may be used to improve Google's products, and that human reviewers may read it. Google's terms also say that sensitive or personal information should not be sent to unpaid services. **This bot still sends questions to the free tier.** Do not send sensitive, confidential, or third-party personal information.
- **Gemini Decisions** (only in the owner's server and authorised servers). The text of your message is sent to Google to decide which AI model to try first. It uses the same free tier.
- **Groq.** According to Groq's documentation, inference data is not retained by default and is not used for training. This has not been re-checked for each release.
- **OpenRouter**, which forwards requests to other model providers. Retention depends on the provider selected. OpenRouter states it does not store prompts unless logging is enabled.

Providers process data under their own terms. BoltZyy cannot delete data that a provider has already received or stored.

**3. How long data is kept (what the code actually does)**

| Data | What happens |
|---|---|
| AI conversation history | In memory only; removed after 30 minutes of inactivity or on restart. |
| Daily usage counters | Deleted when they are more than 7 days old. This check runs when the bot starts, not continuously. |
| Usage ledger (no message content) | Deleted when more than 90 days old. Same startup check. |
| Moderation logs, warnings, verification records, softban and pass records, banned-word rules, server settings, server authorisation records, trusted and blocked lists | **No automatic deletion.** They stay until an admin or the operator removes them. |
| Database backup (`/backup` and scheduled backups) | The temporary file is deleted after it is sent. The compressed copy is posted to the Discord backup channel configured by the owner (`/modconfig backup-channel`). It stays there until the channel owner or a channel member deletes it. |

**4. Who can access data**
Only the operator and people the operator authorises. Backups contain data for all servers served by the instance and are sent to a Discord channel. **Anyone who can read that channel can read the backups.** Keeping the backup channel private, and controlling who can access it, is the responsibility of the operator of the instance. The bot does not check whether the channel is private.

**5. Your choices**
- Use `/privacy` to see what is deleted and to delete your data. Deletion removes your consent record, your usage history, your in-memory conversation, and your Trusted status. Moderation logs, warnings, blocklist entries, and audit records are kept, as the server needs them for safety; they may contain your user ID. Data already sent to AI providers must be requested from them directly.
- To ask what data is held about you, contact Discord **@boltz4_v**.
- Removing a user ID from a list (for example, unblocking or removing trusted status) is done by the operator.
- Use `/terms` to accept the terms, or to withdraw your consent at any time. Withdrawal stops AI features for you immediately.
- Data already sent to a third-party provider must be requested from that provider.

**6. Age**
AI features are intended only for users aged 18 or older. Discord requires users to be at least 13. The bot does not verify age. This limit comes from the terms of the AI providers in use, which do not state clearly how they apply to public Discord bots.

**7. Security**
Data is stored in an SQLite database on the host. It is not encrypted by the application. Access to the host and the database is limited to the operator. Backup copies are stored in the Discord backup channel; their security depends on that channel's settings and members, which the operator controls. No system is completely secure.

**8. Changes**
This policy may be updated. Its date shows the last change. The policy describes the current behaviour of the code at the commit above; it does not describe features that are not yet implemented.

---

## Bahasa Indonesia

**1. Data yang diproses**
- **ID Discord** (pengguna, server, channel, pesan) untuk mengenali pengguna, membatasi pemakaian, dan membalas pesan.
- **Isi pesan** yang dikirim ke bot (perintah, mention, atau pertanyaan), supaya bot bisa menjawab atau memoderasi.
- **Gambar** yang Anda lampirkan ke pertanyaan AI, hanya di server yang mengaktifkan Vision.
- **Pesan yang Anda balas** saat meminta bot, sebagai konteks.
- **Penghitung pemakaian** per pengguna dan per server, untuk kuota.
- **Data moderasi dan verifikasi**: peringatan, log moderasi, dan catatan verifikasi. Jawaban verifikasi disimpan sebagai hash, bukan teks asli.
- **Catatan persetujuan** (hanya jika Anda memakai fitur AI): ID Anda, versi ketentuan dan kebijakan privasi, waktu menerima, pernyataan bahwa Anda berusia 18 tahun atau lebih, dan waktu penarikan jika ada.
- **Pengaturan server dan daftar akses**: channel, aturan, pesan selamat datang, status otorisasi server, dan daftar ID pengguna Trusted dan diblokir.

**Yang tidak disimpan ke disk:** isi percakapan AI. Riwayat percakapan hanya ada di memori, paling lama 30 menit tanpa aktivitas, dan berisi paling banyak enam giliran terakhir.

**2. Ke mana data dikirim (penting)**
Fitur AI mengirim teks pertanyaan dan gambar (jika ada) ke penyedia AI pihak ketiga:
- **Google Gemini API, tier gratis.** Ketentuan Google menyatakan bahwa konten yang dikirim ke tier gratis dapat dipakai Google untuk meningkatkan produknya, dan peninjau manusia dapat membacanya. Ketentuan Google juga menyatakan bahwa informasi sensitif atau pribadi sebaiknya tidak dikirim ke layanan tanpa bayar. **Bot ini tetap mengirim pertanyaan ke tier gratis tersebut.** Jangan kirim informasi sensitif, rahasia, atau data pribadi orang lain.
- **Gemini Decisions** (hanya di server owner dan server yang diotorisasi). Teks pesan Anda dikirim ke Google untuk menentukan model AI mana yang dicoba lebih dulu. Memakai tier gratis yang sama.
- **Groq.** Menurut dokumentasi Groq, data inferensi tidak disimpan secara default dan tidak dipakai untuk pelatihan. Ini belum diperiksa ulang untuk setiap rilis.
- **OpenRouter**, yang meneruskan permintaan ke penyedia model lain. Retensi bergantung pada penyedia yang dipilih. OpenRouter menyatakan tidak menyimpan prompt kecuali logging diaktifkan.

Penyedia memproses data sesuai ketentuan mereka sendiri. BoltZyy tidak dapat menghapus data yang sudah diterima dan disimpan penyedia.

**3. Berapa lama data disimpan (sesuai perilaku kode)**

| Data | Yang terjadi |
|---|---|
| Riwayat percakapan AI | Hanya di memori; dihapus setelah 30 menit tanpa aktivitas atau saat bot dimulai ulang. |
| Penghitung pemakaian harian | Dihapus jika berumur lebih dari 7 hari. Pemeriksaan ini berjalan saat bot dimulai, bukan terus-menerus. |
| Buku besar pemakaian (tanpa isi pesan) | Dihapus jika berumur lebih dari 90 hari. Pemeriksaan yang sama saat start. |
| Log moderasi, peringatan, catatan verifikasi, catatan softban dan pass, aturan kata terlarang, pengaturan server, catatan otorisasi server, daftar Trusted dan diblokir | **Tidak ada penghapusan otomatis.** Data tetap ada sampai admin atau operator menghapusnya. |
| Cadangan database (`/backup` dan cadangan terjadwal) | Berkas sementara dihapus setelah dikirim. Salinan terkompresi dikirim ke channel cadangan Discord yang diatur owner (`/modconfig backup-channel`). Salinan itu tetap ada sampai pemilik channel atau anggota channel menghapusnya. |

**4. Siapa yang dapat mengakses data**
Hanya operator dan orang yang diberi wewenang oleh operator. Cadangan berisi data seluruh server yang dilayani instance dan dikirim ke channel Discord. **Siapa pun yang bisa membaca channel itu dapat membaca cadangannya.** Menjaga channel cadangan tetap privat, dan mengatur siapa yang bisa mengaksesnya, menjadi tanggung jawab operator instance. Bot tidak memeriksa apakah channel itu privat.

**5. Pilihan Anda**
- Untuk menanyakan data apa yang tersimpan tentang Anda, atau meminta penghapusan, hubungi Discord **@boltz4_v**.
- Menghapus ID dari daftar blokir dilakukan oleh operator.
- Gunakan `/terms` untuk menerima ketentuan, atau menarik persetujuan kapan saja. Penarikan langsung menghentikan fitur AI untuk Anda.
- Gunakan `/privacy` untuk melihat apa yang dihapus dan menghapus data Anda. Penghapusan menghapus catatan persetujuan, riwayat pemakaian, riwayat percakapan di memori, dan status Trusted Anda. Log moderasi, peringatan, daftar blokir, dan catatan audit tetap disimpan karena dibutuhkan server untuk keamanan; catatan itu mungkin memuat ID pengguna Anda. Data yang sudah dikirim ke penyedia AI harus diminta langsung ke penyedia tersebut.
- Data yang sudah dikirim ke penyedia pihak ketiga harus diminta langsung ke penyedia tersebut.

**6. Usia**
Fitur AI hanya ditujukan untuk pengguna berusia 18 tahun atau lebih. Discord mensyaratkan usia minimal 13 tahun. Bot tidak memverifikasi usia. Batasan ini berasal dari ketentuan penyedia AI yang dipakai, yang tidak menyatakan secara jelas penerapannya untuk bot Discord publik.

**7. Keamanan**
Data disimpan di database SQLite pada server hosting. Data tidak dienkripsi oleh aplikasi. Akses ke server dan database dibatasi untuk operator. Salinan cadangan tersimpan di channel Discord; keamanannya bergantung pada pengaturan dan anggota channel itu, yang dikendalikan operator. Tidak ada sistem yang sepenuhnya aman.

**8. Perubahan**
Kebijakan ini dapat diperbarui. Tanggal di bagian atas menunjukkan perubahan terakhir. Kebijakan ini menjelaskan perilaku kode pada commit di atas; fitur yang belum diterapkan tidak dijelaskan sebagai tersedia.
