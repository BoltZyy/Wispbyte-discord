# Ovelia

Ovelia is an experimental, open-source Discord bot built for learning, tinkering, and community use. It combines multi-provider AI chat with modular moderation and server-management features.

This is a hobby project, not a commercial service. It is provided **as is**, with no promise of uninterrupted availability, ongoing maintenance, support, or future development.

> **Project status:** Features and configuration may change without notice. The project may be paused or discontinued at any time. Check the source and the latest commits before deploying.

## What it includes

### AI
- Multi-provider routing for Google Gemini, Groq, and OpenRouter.
- Provider fallback, request timeouts, health checks, and circuit-breaker behavior.
- Local request categorization to prioritize lighter or stronger models.
- Optional Gemini Decisions API integration (disabled by default).
- Image input (Vision) with validation and download limits.
- Persistent usage accounting, configurable quotas, and global/provider kill switches.
- Owner, trusted, public, and blocked access policies, plus per-server authorization controls.

### Discord and moderation
- Slash-command AI entry point: `/tanya`.
- Prefix/mention-based AI entry points, subject to the configured policy.
- Verification workflows.
- Warning and moderation configuration commands.
- Banned-word rules, message filtering, challenge/pass flows.
- Softban verification workflow.
- SQLite-backed audit records and compressed database backups.

The exact feature set and availability depend on the current source, environment configuration, Discord permissions, and third-party provider availability. Some workflows may require live testing in a Discord server.

## Tech stack

- Node.js **22.16.0 or newer** (see `package.json`).
- discord.js.
- Google GenAI SDK, Groq SDK, and OpenAI SDK (used for compatible provider APIs).
- Built-in `node:sqlite` storage.
- Node.js built-in test runner.

## Getting started

### 1. Clone

```bash
git clone https://github.com/BoltZyy/Wispbyte-discord.git
cd Wispbyte-discord
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment

Create a `.env` file or configure environment variables in your hosting panel. At minimum, provide the Discord bot token and the provider API keys you intend to use.

Common variable names supported by the current code include:

| Variable | Purpose |
| --- | --- |
| `DISCORD_TOKEN` | Discord bot token |
| `GEMINI_KEY_1`, `GEMINI_KEY_2` | Google Gemini API keys |
| `GROQ_KEY` | Groq API key |
| `OPENROUTER_KEY` | OpenRouter API key |
| `OWNER_ID` | Discord user ID of the bot operator |
| `OWNER_GUILD_ID` | Primary/owner guild ID |
| `COMMAND_PREFIX` | Prefix AI trigger (default is configured in source) |
| `DB_PATH` | SQLite database path |
| `PUBLIC_ACCESS` | Public access launch switch |
| `REPO_URL` | Repository URL used in quota-related guidance |

Additional optional variables configure model selection, limits, routing, backups, and provider metadata. Check `src/config/env.js` and the relevant source modules for the exact current names and defaults. Do not assume every optional variable is required.

**Keep secrets private.** Never commit Discord tokens, API keys, database files, runtime configuration, or other credentials to Git.

### 4. Run

```bash
npm start
```

Development mode:

```bash
npm run dev
```

### 5. Test

```bash
npm test
npm run smoke
```

The smoke test uses installed dependencies and does not require connecting the bot to Discord. Tests and smoke checks do not replace a controlled live-server test.

## Project layout

```text
.
├── index.js
├── src/
│   ├── ai/          # Providers, routing, policy, vision, usage
│   ├── config/      # Environment configuration
│   ├── core/        # Shared logic and utilities
│   ├── discord/     # Commands, interactions, moderation
│   └── storage/     # SQLite, repositories, backups
├── scripts/         # Smoke-test helpers
├── test/            # Automated tests and fixtures
├── docs/
│   └── HANDOVER.md  # Detailed technical handover (may contain historical status)
├── package.json
└── README.md
```

## Hosting

Ovelia can run as a persistent Node.js process on a host that supports the required Node.js version and SQLite runtime. The project has been developed with Wispbyte hosting in mind, but hosting configuration, availability, resource limits, and deployment behavior are controlled by the hosting provider.

See [Wispbyte's website](https://wispbyte.com/) and review its current terms before deploying.

## Third-party services and policies

Ovelia can send requests or data to third-party services depending on enabled features and configuration. Users and operators should review the applicable terms and privacy documentation themselves:

- [Google AI Studio / Gemini API Terms](https://ai.google.dev/gemini-api/terms)
- [Google AI Studio Terms](https://aistudio.google.com/terms)
- [Groq Services Agreement](https://console.groq.com/docs/legal/services-agreement)
- [OpenRouter Terms of Service](https://openrouter.ai/terms)
- [Wispbyte](https://wispbyte.com/)

Third-party terms, model/provider policies, availability, and data-handling practices may change. A provider may have additional terms for particular models or features. Listing a service here is informational and does not mean every integration is enabled in every deployment.

Users are encouraged to read the relevant policies before using Ovelia. Users are responsible for providing truthful information when asked to make an eligibility or consent declaration and for complying with applicable third-party terms. This does **not** remove responsibilities that applicable law or a provider agreement places on the project operator.

## Privacy and data

Ovelia uses Discord data and may process prompts, conversation context, and image attachments when AI features are invoked. It also stores operational information such as server settings, moderation records, usage counters, and audit metadata in SQLite. Depending on configuration, requests may be sent to enabled AI providers.

Operators deploying their own instance are responsible for configuring it appropriately, securing credentials and stored data, reviewing provider terms, and publishing any privacy disclosures required for their deployment. Do not send secrets or sensitive personal information in prompts.

This README is not a complete privacy policy. The actual data processed depends on the deployed version and its configuration.

## Open source, contributions, and project scope

Ovelia is shared so people can inspect it, learn from it, experiment, and make their own forks under the MIT License.

This is a personal, non-commercial hobby project. There is no commitment to:
- keep the project online or actively maintained;
- provide technical support or respond to every issue;
- fix every bug or implement feature requests;
- review or accept pull requests;
- preserve compatibility with every provider, model, Discord API version, or hosting platform.

Contributions and community forks are welcome, but they are voluntary. The maintainer may accept, decline, or leave contributions and requests unanswered. Fork maintainers are responsible for their own changes, deployments, and services.

For ordinary setup or usage questions, check this README and the source first. For important security issues or serious privacy concerns, use the maintainer contact listed on the GitHub profile. No response-time guarantee is made.

## Disclaimer

Ovelia is provided **“AS IS”**, without warranties or conditions of any kind, express or implied, to the extent permitted by applicable law. The maintainer does not guarantee that Ovelia will be error-free, secure in every environment, accurate, available, or fit for a particular purpose.

Use it at your own discretion. Operators should review the code and test changes before deploying them. Nothing in this README excludes liability or obligations that cannot lawfully be excluded.

## License

Licensed under the [MIT License](LICENSE). Copyright (c) 2027 BoltZyy.
