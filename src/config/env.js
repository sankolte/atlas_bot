import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const requiredEnvVars = [
  'BOT_TOKEN',
  'DATABASE_URL',
  'OPENAI_API_KEY',
  'NEWS_API_KEY'
];

for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    console.warn(`[WARNING] Missing required environment variable: ${envVar}`);
  }
}

function resolveWebhookDomain() {
  const raw = process.env.WEBHOOK_DOMAIN || process.env.RENDER_EXTERNAL_URL || '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed || null;
}

function resolveWebhookSecret(botToken) {
  if (process.env.WEBHOOK_SECRET && process.env.WEBHOOK_SECRET.trim()) {
    return process.env.WEBHOOK_SECRET.trim();
  }
  if (!botToken) return null;
  // Deterministic Telegram-safe secret token ([A-Za-z0-9_-]{1,256}) derived from BOT_TOKEN
  return crypto.createHash('sha256').update(`atlas_wh_${botToken}`).digest('hex').slice(0, 48);
}

function resolveEncryptionKey(botToken) {
  const source = (process.env.ENCRYPTION_KEY && process.env.ENCRYPTION_KEY.trim())
    || (botToken ? `atlas_enc_${botToken}` : 'atlas_default_dev_key');
  return crypto.createHash('sha256').update(source).digest();
}

export const config = {
  botToken: process.env.BOT_TOKEN,
  databaseUrl: process.env.DATABASE_URL,
  openaiApiKey: process.env.OPENAI_API_KEY,
  newsApiKey: process.env.NEWS_API_KEY,
  redisUrl: process.env.REDIS_URL || null,
  newsRetentionDays: parseInt(process.env.NEWS_RETENTION_DAYS || '14', 10),
  webhookDomain: resolveWebhookDomain(),
  webhookSecret: resolveWebhookSecret(process.env.BOT_TOKEN),
  encryptionKey: resolveEncryptionKey(process.env.BOT_TOKEN),
  chatRateLimitPerMin: parseInt(process.env.CHAT_RATE_LIMIT_PER_MIN || '15', 10),
  briefingConcurrency: parseInt(process.env.BRIEFING_CONCURRENCY || '5', 10),
  rssConcurrency: parseInt(process.env.RSS_CONCURRENCY || '5', 10),
  port: parseInt(process.env.PORT || '3000', 10),
};

export default config;
