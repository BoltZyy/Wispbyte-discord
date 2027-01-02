'use strict';

const {
  Client, Events, GatewayIntentBits, Options, Partials, REST, Routes,
} = require('discord.js');
const { isKnownModelOverride } = require('./ai/models');
const { buildProviderRegistry } = require('./ai/providers');
const { validateEnv } = require('./config/env');
const { formatWelcomeMessage } = require('./core/text');
const { buildCommandList } = require('./discord/commands');
const { registerInteractionHandler } = require('./discord/interactions');
const { buildModerationCommandList, createModeration } = require('./discord/moderation');
const { buildVerificationCommandList, createVerification } = require('./discord/verification');
const { buildBannedWordCommandList, createBannedWords } = require('./discord/bannedWords');
const { buildModpassCommandList, createWordFilter } = require('./discord/wordFilter');
const { buildSoftbanVerifyCommandList, createSoftbanVerify } = require('./discord/softbanVerify');
const { registerMessageHandler } = require('./discord/messages');
const { startActivityRotation } = require('./discord/presence');
const { OWNER_ID } = require('./core/owner');
const { initStorage } = require('./storage');
const { createKillSwitch } = require('./ai/killSwitch');
const { createPolicy } = require('./ai/policy');
const { createUsage } = require('./ai/usage');
const { createTrusted } = require('./ai/trusted');
const { buildSystemCommandList, createSystem } = require('./discord/system');
const { buildGuildCommandList, createGuildAdmin } = require('./discord/guild');
const { buildTanyaCommandList, createTanya } = require('./discord/tanya');
const { buildConsentCommandList, createConsent } = require('./discord/consent');
const { createAsk } = require('./ai/ask');
const { createVision } = require('./ai/vision');
const { createDecisions } = require('./ai/decisions');
const { createHealth } = require('./ai/health');
const { createQuotaNotifier } = require('./discord/quotaNotice');
const { DEFAULT_SYSTEM_PROMPT } = require('./ai/persona');
const { modelConfig, welcomeConfig } = require('./storage/state');

/* =========================================================================
 * MAIN INITIALIZATION & STARTUP
 *
 * OPTIMASI RAM utama ada di sini:
 * - makeCache: GuildMemberManager/MessageManager/PresenceManager di-nol-kan.
 *   Intent GuildMembers TETAP ada sehingga event guildMemberAdd tetap jalan;
 *   yang dimatikan hanya cache-nya (yang tadinya menyimpan seluruh member
 *   dari seluruh guild ke memori tanpa perlu).
 * - Tidak ada express / server HTTP — bot ini proses long-lived (bukan
 *   serverless) dan tidak butuh port terbuka. Kalau kamu memang butuh endpoint uptime
 *   monitor eksternal, beri tahu saya, saya tambahkan native http (~10 baris,
 *   jauh lebih ringan dari express).
 * ========================================================================= */
async function main() {
  validateEnv();

  const token = process.env.DISCORD_TOKEN || process.env.Discord_token;

  let providers = [];
  try {
    providers = buildProviderRegistry(process.env);
    console.log(`✅ ${providers.length} AI provider(s) active: ${providers.map((p) => p.id).join(', ')}`);
  } catch (err) {
    console.warn(`⚠️  No AI providers configured — AI replies disabled. (${err.message})`);
  }

  // Database SQLite untuk fitur moderasi (tahap berikutnya). Tidak pernah melempar:
  // kalau gagal, storage = null dan fitur AI tetap berjalan.
  const storage = initStorage();
  if (storage) process.once('exit', () => { try { storage.close(); } catch { /* sudah tertutup */ } });

  // Kill switch & kebijakan AI. Mode dibaca dari database; database tidak terbaca = AI berhenti (fail-closed).
  const killSwitch = createKillSwitch({ storage });
  const trusted = createTrusted({ storage });
  const usage = createUsage({ storage, ownerGuildId: process.env.OWNER_GUILD_ID });
  const policy = createPolicy({ storage, killSwitch, trusted, ownerGuildId: process.env.OWNER_GUILD_ID });
  try {
    console.log(`[AI] Mode saat start: ${killSwitch.getMode()}`);
  } catch (err) {
    console.error(`[AI] Mode tidak bisa dibaca (${err.message}) — AI dinonaktifkan (fail-closed).`);
  }
  try {
    const pruned = usage.prune();
    console.log(`[AI] Kuota: ${usage.describeLimits()}${pruned.counters + pruned.ledger ? ` — dibersihkan: ${pruned.counters} penghitung, ${pruned.ledger} catatan lama` : ''}`);
  } catch (err) {
    console.error(`[AI] Kuota tidak bisa dibaca (${err.message}) — permintaan AI akan ditolak (fail-closed).`);
  }
  const health = createHealth();
  const system = createSystem({ killSwitch, ownerId: OWNER_ID, usage, trusted, health });
  const guildAdmin = createGuildAdmin({ storage, ownerId: OWNER_ID, ownerGuildId: process.env.OWNER_GUILD_ID });

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,   // tetap ada — dibutuhkan untuk guildMemberAdd
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
    // Partials.Message: cache pesan dimatikan, jadi tanpa ini event messageUpdate (edit pesan) tidak pernah terkirim
    // dan edit bisa melewati filter kata terlarang.
    partials: [Partials.Channel, Partials.Message],
    // Default seluruh pesan bot: tidak pernah mem-ping @everyone/@here atau role.
    allowedMentions: { parse: ['users'], repliedUser: true },
    makeCache: Options.cacheWithLimits({
      GuildMemberManager: 0,   // jangan cache member sama sekali
      MessageManager: 0,       // jangan cache pesan
      PresenceManager: 0,      // jangan cache presence
      UserManager: 50,         // batasi cache user ke 50 entri terbaru
      ReactionManager: 0,
    }),
    sweepers: {
      ...Options.DefaultSweeperSettings,
      users: { interval: 3600, filter: () => () => true },
    },
  });

  if (!isKnownModelOverride(modelConfig)) {
    console.warn(`[Model] model_config.json menunjuk ke "${modelConfig.activeProviderType}/${modelConfig.activeModelId}" yang tidak ada di PROVIDER_MODEL_TIERS — override diabaikan. Jalankan /model set atau /model reset.`);
  } else if (modelConfig.activeProviderType) {
    console.log(`[Model] Override manual aktif: ${modelConfig.activeProviderType}/${modelConfig.activeModelId} (Attempt #1). Jalankan /model reset untuk kembali ke urutan otomatis.`);
  }

  const moderation = createModeration({ storage, ownerId: OWNER_ID });
  const softbanVerify = createSoftbanVerify({ storage });
  const verification = createVerification({ storage, softbanVerify });
  const bannedWords = createBannedWords({ storage });
  const wordFilter = createWordFilter({ storage, bannedWords });
  wordFilter.register(client); // edit pesan (messageUpdate)
  // Satu jalur AI (src/ai/ask.js) untuk !tanya/mention/trigger dan /tanya.
  const prefixValue = process.env.COMMAND_PREFIX || '!tanya';
  const systemPromptValue = process.env.SYSTEM_PROMPT || process.env.Personality;
  const quotaNotifier = createQuotaNotifier();
  const effectivePrompt = systemPromptValue?.trim() || DEFAULT_SYSTEM_PROMPT;
  // Gemini Decisions memakai key Gemini pertama (tanpa env baru). Mati kecuali DECISIONS_MODE diset.
  const decisions = createDecisions({ apiKey: process.env.GEMINI_KEY_1 || process.env.Gemini_API, health, usage });
  if (decisions.enabled) console.log(`[Decisions] mode=${decisions.mode} cakupan=${decisions.scope} timeout=${decisions.timeoutMs}ms batas=${decisions.dailyLimit}/hari`);
  const ask = createAsk({ providers, policy, usage, modelConfig, systemPrompt: effectivePrompt, health, decisions });
  const vision = createVision();
  const tanya = createTanya({ ask, quotaNotifier, ownerId: OWNER_ID, vision });
  const consent = createConsent({ storage, usage, conversations: require('./core/conversations').conversations, trusted });

  registerInteractionHandler(client, providers, { moderation, verification, bannedWords, wordFilter, softbanVerify, system, guildAdmin, tanya, consent });
  registerMessageHandler(client, providers, {
    prefix:       prefixValue,
    systemPrompt: systemPromptValue,
    wordFilter,
    policy,
    usage,
    ask,
    quotaNotifier,
    vision,
  });

  client.once(Events.ClientReady, async () => {
    console.log(`🤖 Logged in as ${client.user.tag}!`);
    startActivityRotation(client, welcomeConfig.activity);
    moderation.startScheduler(client); // backup terjadwal (jika channel backup diatur)

    const rest = new REST({ version: '10' }).setToken(token);
    try {
      console.log('Refreshing application (/) commands...');
      await rest.put(Routes.applicationCommands(client.user.id), { body: [...buildCommandList(), ...buildModerationCommandList(), ...buildVerificationCommandList(), ...buildBannedWordCommandList(), ...buildModpassCommandList(), ...buildSoftbanVerifyCommandList(), ...buildSystemCommandList(), ...buildGuildCommandList(), ...buildTanyaCommandList(), ...buildConsentCommandList()] });
      console.log('Successfully reloaded application (/) commands.');
    } catch (error) {
      console.error('Failed to register slash commands:', error);
    }
  });

  client.on('guildMemberAdd', async (member) => {
    try {
      const cfg = welcomeConfig.welcome;
      if (!cfg.channelId) return;
      const channel = member.guild.channels.cache.get(cfg.channelId);
      if (!channel) return;
      await channel.send(formatWelcomeMessage(cfg.message, member));
    } catch (err) {
      console.error('[Welcome] Error:', err);
    }
  });

  client.on('error', (err) => console.error('[Discord Client Error]', err));
  process.on('unhandledRejection', (err) => console.error('[Unhandled Rejection]', err));

  await client.login(token);
}

module.exports = {
  main,
};
