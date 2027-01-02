# Ovelia

Ovelia is an experimental, open-source Discord bot for learning, tinkering, and community fun. It combines multi-provider AI chat with moderation and server tools.

> **This is a hobby project.** It is provided **"AS IS"**, with no promise of uptime, maintenance, support, or future development. It may change, pause, or be discontinued at any time. Read the source and the latest commits before you run it.

**Ringkasan singkat (Bahasa Indonesia):** Ovelia adalah bot Discord open-source eksperimental untuk belajar dan bersenang-senang. Ini proyek hobi nonkomersial, disediakan apa adanya, tanpa jaminan uptime, pemeliharaan, atau dukungan. Fitur AI mengirim pertanyaan ke penyedia AI pihak ketiga. Baca `PRIVACY.md` dan `TERMS.md` sebelum memakainya. Detail ada di bagian akhir README ini.

---

## What it does

### AI
- Routes requests across **Google Gemini**, **Groq**, and **OpenRouter**, with fallback when a provider or model fails.
- Per-provider health tracking and cooldowns (circuit breaker), plus a per-message attempt limit.
- Local request categories (simple, general, complex, coding, vision) decide which models are tried first.
- **Vision:** JPEG, PNG, and WebP images are validated and downloaded under strict limits. Enabled only in the owner's server and authorised servers.
- **Gemini Decisions** (optional, off by default): a classification call that can run in *shadow* mode (logged, does not change routing) or *active* mode.
- Daily quotas per user, per server, and globally, plus a global provider-attempt budget and a persistent kill switch (pause, public shutdown, global shutdown, per-provider disable).

### Discord
- Prefix and mention AI entry points (`!tanya` by default) and the `/tanya` slash command, both using the same policy and quota path.
- `/terms` to read and accept the terms before using AI features (or withdraw consent), and `/privacy` to see what is deleted and to delete your data.
- Server authorisation (`/guild`): servers can be authorised, disabled, or set back to public. Bot owner only.
- Moderation and server tools: warnings, modlog, banned-word rules, message filtering with challenge/pass flows, verification workflows, and softban verification.
- Compressed database backups (`/backup`, plus an optional daily schedule) posted to a Discord backup channel that the owner configures with `/modconfig backup-channel`. **Anyone who can read that channel can read the backups, so keep it private.** Keeping it private is the responsibility of the operator; the bot does not check channel privacy.

The exact feature set depends on the source you run, your environment variables, Discord permissions, and provider availability. Test in a controlled server before you rely on any feature.

---

## Access model

| Tier | Who | AI access |
|---|---|---|
| Owner | The user whose ID is `OWNER_ID` | Yes. Higher per-minute limit, and no per-user daily quota. Still subject to global limits and the kill switch. |
| Trusted | Users added with `/system trusted-add` | Yes. No per-user daily quota. |
| Authorised server | Servers marked with `/guild authorize` | Yes, with a per-server daily quota. Vision is allowed. |
| Public server | Any other server | Only if `PUBLIC_ACCESS=1` (default). Small per-user and per-server daily quotas. No Vision. |
| Disabled server | Servers set with `/guild disable` | No. The bot stays silent there. |
| DM | Direct messages | No AI. |

The **owner's server** (`OWNER_GUILD_ID`) is treated as owner-tier for server-level limits.

---

## Getting started

### Requirements
- **Node.js 22.16.0 or newer** (see `engines` in `package.json`). Node's built-in `node:sqlite` module is used for storage.
- A Discord application with a bot token.
- At least one AI provider key, if you want AI features.

### 1. Clone and install
```bash
git clone https://github.com/BoltZyy/Wispbyte-discord.git
cd Wispbyte-discord
npm install
```

### 2. Configure
Create a `.env` file in the project root, or set these in your hosting panel.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | Yes | Discord bot token. (`Discord_token` is also read.) |
| `OWNER_ID` | Yes, for owner commands | Discord user ID of the bot owner. There is **no default**; if unset, no one is owner and owner commands are refused. |
| `OWNER_GUILD_ID` | Recommended | Your main server ID. Backups work only here. Server-level limits for this server are not applied. |
| `GEMINI_KEY_1`, `GEMINI_KEY_2` | For Gemini | Google AI Studio API keys. (`Gemini_API`, `Gemini_API_2` are also read.) |
| `GROQ_KEY` | For Groq | Groq API key. (`Groq_API` is also read.) |
| `OPENROUTER_KEY` | For OpenRouter | OpenRouter API key. (`Openrouter_API` is also read.) |
| `COMMAND_PREFIX` | No | Text trigger for AI. Default `!tanya`. |
| `SYSTEM_PROMPT` or `Personality` | No | Custom system prompt. |
| `DB_PATH` | No | SQLite file path. Default `data/ovelia.sqlite`. |
| `PUBLIC_ACCESS` | No | `1` (default) lets public servers use AI with small limits. `0` makes non-authorised servers silent. |
| `REPO_URL` | No | Repository link shown in "quota reached" messages. Use `http(s)` only. |

Optional tuning variables (quotas, timeouts, routing, Vision limits, Decisions, backups) are listed in `.env.example`. Defaults are safe for a small hobby deployment. Do not assume you must set them.

**Keep secrets private.** Never commit tokens, API keys, `.env`, the `data/` folder, or backups to Git.

### 3. Run
```bash
npm start        # production
npm run dev      # restarts on file changes
```

### 4. Test
```bash
npm test         # unit and integration tests (no Discord connection needed)
npm run smoke    # checks real dependencies and command definitions
```

Tests do not replace a live test in a real server.

### 5. Set up the backup channel (optional)

In your main server (the one set as `OWNER_GUILD_ID`), create a **private** text channel and run `/modconfig backup-channel` to select it. Backups are sent there by `/backup` (owner only) and by the daily schedule. Backups are limited in size by `BACKUP_MAX_MB` (default 8); larger databases fail to send and are logged.

### 6. Invite the bot
Invite it with the `bot` and `applications.commands` scopes. Give only the Discord permissions your features need.

---

## Privacy, terms, and licence

- **[PRIVACY.md](PRIVACY.md)** describes what data the instance processes, where AI requests go, how long data is kept, and where backups go. **Read it before enabling AI features.** Google's free tier may use content and involve human review. Do not send sensitive information to the bot.
- **[TERMS.md](TERMS.md)** describes the terms of use of the instance operated by the project maintainer.
- **[LICENSE](LICENSE)**: MIT License.

**If you run a fork or your own instance, you must write your own privacy policy and terms.** Those documents describe only the instance operated by the maintainer. You are responsible for your own data processing, provider choices, and compliance with applicable law.

---

## Project status, maintenance, and support

Ovelia is a personal, non-commercial project built for learning and fun.

- **No maintenance guarantee.** Development may stop, pause, or be abandoned at any time.
- **No bug-fix guarantee.** Bugs, unexpected behaviour, downtime, and incompatibility with dependency or third-party changes can happen.
- **No support guarantee.** For ordinary setup or usage questions, check this README and the source first.
- **Contributions are welcome** through forks, issues, and pull requests, under the MIT License. The maintainer is not obliged to accept, review, or answer any of them.

**Contact:** Discord **@boltz4_v** (direct message). Use it for important privacy questions, security vulnerabilities, and serious problems that endanger an instance or user data. This is **not** a support service, and there is no guarantee of a response or a fix. Critical security reports get priority when the maintainer is available.

---

## Disclaimer

Ovelia is provided **"AS IS"**, without warranty of any kind, express or implied, to the extent permitted by applicable law. It is not guaranteed to be error-free, accurate, secure in every environment, available, or fit for a particular purpose. AI answers can be wrong. Do not rely on them for medical, legal, or financial decisions.

Operators are responsible for the instances they run: their configuration, provider choices, data, and compliance with applicable law. Nothing in this README removes liability or obligations that cannot lawfully be excluded.

---

## Hosting

Ovelia runs as a persistent Node.js process with a local SQLite file. It has been developed with [Wispbyte](https://wispbyte.com/) in mind. Hosting, resource limits, and availability are controlled by your host. Review its terms before deploying.

Project layout:

```text
index.js          entry point
src/ai/           providers, routing, policy, quotas, vision, health, kill switch
src/discord/      commands, interactions, moderation, verification
src/storage/      SQLite schema, repositories, backups
src/config/       environment loading
src/core/         shared utilities
scripts/          smoke-test helpers
test/             automated tests
docs/HANDOVER.md  detailed technical notes (may include historical status)
```

---

## Ringkasan Bahasa Indonesia

**Apa ini?** Bot Discord open-source eksperimental untuk belajar dan bersenang-senang. Menggabungkan chat AI dari beberapa penyedia (Gemini, Groq, OpenRouter) dengan fitur moderasi dan manajemen server.

**Status:** proyek hobi nonkomersial, disediakan apa adanya (AS IS). Tidak ada jaminan uptime, pemeliharaan, dukungan, atau pengembangan fitur. Proyek dapat dihentikan kapan saja.

**Sebelum memakai:**
- Baca `PRIVACY.md`. Pertanyaan AI dikirim ke penyedia pihak ketiga, termasuk tier gratis Google yang dapat dibaca peninjau manusia. Jangan kirim data sensitif.
- Fitur AI ditujukan untuk pengguna berusia 18 tahun ke atas. Ini pernyataan diri, tidak diverifikasi bot.
- Jika Anda menjalankan fork sendiri, Anda wajib menulis kebijakan privasi dan ketentuan Anda sendiri.

**Cadangan:** dikirim ke channel Discord privat yang diatur owner dengan `/modconfig backup-channel`. Siapa pun yang bisa membaca channel itu bisa membaca cadangannya. Menjaga keamanan channel adalah tanggung jawab operator.

**Kontak:** Discord **@boltz4_v** (DM), untuk masalah privasi penting, kerentanan keamanan, dan masalah serius. Ini bukan layanan dukungan. Pertanyaan umum: baca README ini dulu.
