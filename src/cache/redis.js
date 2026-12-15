import Redis from 'ioredis';
import config from '../config/env.js';

export const CACHE_TTL = {
  PREF: 600,        // 10 minutes
  GLOBAL_NEWS: 900, // 15 minutes
  USER_FEEDS: 600,  // 10 minutes
};

export const CACHE_KEYS = {
  userPref: (telegramId) => `atlas:pref:${String(telegramId)}`,
  globalNews: (days = 3, limit = 15) => `atlas:news:global:${days}:${limit}`,
  userFeeds: (userId) => `atlas:feeds:${String(userId)}`,
};

let redisClient = null;
let initialized = false;
let lastErrorLogAt = 0;

function isValidRedisUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.includes('your_') || trimmed.includes('here')) return false;
  return trimmed.startsWith('redis://') || trimmed.startsWith('rediss://');
}

function logThrottledError(context, err) {
  const now = Date.now();
  if (now - lastErrorLogAt > 30000) {
    lastErrorLogAt = now;
    console.warn(`[Cache] ${context} (falling back to Postgres):`, err?.message || err);
  }
}

/**
 * Lazily initialize a singleton ioredis client when REDIS_URL is configured.
 * Strictly fail-open: returns null if REDIS_URL is absent or invalid.
 */
export function getRedisClient() {
  if (initialized) return redisClient;
  initialized = true;

  const url = config.redisUrl;
  if (!isValidRedisUrl(url)) {
    console.log('[Cache] REDIS_URL not configured — running in fail-open mode (direct Postgres).');
    redisClient = null;
    return null;
  }

  try {
    const isTls = url.startsWith('rediss://');
    redisClient = new Redis(url, {
      ...(isTls ? { tls: {} } : {}),
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 5000,
      retryStrategy(times) {
        return Math.min(times * 500, 10000);
      },
    });

    redisClient.on('ready', () => {
      console.log('[Cache] Redis connected and ready.');
    });

    redisClient.on('error', (err) => {
      logThrottledError('Redis connection error', err);
    });
  } catch (err) {
    logThrottledError('Redis init failed', err);
    redisClient = null;
  }

  return redisClient;
}

export function isRedisReady() {
  const client = getRedisClient();
  return Boolean(client && client.status === 'ready');
}

/**
 * Fail-open JSON GET from Redis.
 * @param {string} key
 * @returns {Promise<any|null>}
 */
export async function cacheGetJson(key) {
  const client = getRedisClient();
  if (!client || client.status !== 'ready') return null;

  try {
    const raw = await client.get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    logThrottledError(`GET ${key} failed`, err);
    return null;
  }
}

/**
 * Fail-open JSON SET with TTL (in seconds).
 * @param {string} key
 * @param {any} value
 * @param {number} ttlSeconds
 */
export async function cacheSetJson(key, value, ttlSeconds) {
  const client = getRedisClient();
  if (!client || client.status !== 'ready') return false;

  try {
    const payload = JSON.stringify(value);
    await client.set(key, payload, 'EX', ttlSeconds);
    return true;
  } catch (err) {
    logThrottledError(`SET ${key} failed`, err);
    return false;
  }
}

/**
 * Fail-open DEL for one or more cache keys.
 * @param {...string} keys
 */
export async function cacheDel(...keys) {
  const client = getRedisClient();
  const validKeys = keys.flat().filter(Boolean);
  if (!client || client.status !== 'ready' || validKeys.length === 0) return false;

  try {
    await client.del(...validKeys);
    return true;
  } catch (err) {
    logThrottledError(`DEL ${validKeys.join(',')} failed`, err);
    return false;
  }
}

/**
 * Gracefully close Redis connection on process shutdown.
 */
export async function closeRedis() {
  if (!redisClient) return;
  const client = redisClient;
  redisClient = null;
  initialized = false;

  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}

export default {
  CACHE_TTL,
  CACHE_KEYS,
  getRedisClient,
  isRedisReady,
  cacheGetJson,
  cacheSetJson,
  cacheDel,
  closeRedis,
};
