import crypto from 'node:crypto';
import Redis from 'ioredis';
import config from '../config/env.js';

export const CACHE_TTL = {
  PREF: 600,             // 10 minutes
  GLOBAL_NEWS: 900,      // 15 minutes
  USER_FEEDS: 600,       // 10 minutes
  SESSION: 1800,         // 30 minutes
  CHAT_LOCK: 30,         // 30 seconds
  BRIEFING_LOCK: 300,    // 5 minutes
  RATE_LIMIT_WINDOW: 60, // 60 seconds
  LAST_BRIEFING: 86400,  // 24 hours
};

export const CACHE_KEYS = {
  userPref: (telegramId) => `atlas:pref:${String(telegramId)}`,
  globalNews: (days = 3, limit = 15) => `atlas:news:global:${days}:${limit}`,
  userFeeds: (userId) => `atlas:feeds:${String(userId)}`,
  session: (key) => `atlas:session:${String(key)}`,
  chatLock: (telegramId) => `atlas:lock:chat:${String(telegramId)}`,
  briefingLock: (userId) => `atlas:lock:briefing:${String(userId)}`,
  chatRateLimit: (telegramId) => `atlas:rl:chat:${String(telegramId)}`,
  lastBriefing: (telegramId) => `atlas:last_briefing:${String(telegramId)}`,
};

// In-process fallbacks when Redis is unavailable (single-instance safety)
const memoryLocks = new Map();
const memorySessions = new Map();
const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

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
 * Acquire an atomic distributed lock (`SET key token NX EX ttlSeconds`).
 * Falls back to an in-process lock map if Redis is unavailable so single-instance
 * deployments still prevent race conditions.
 * @param {string} key
 * @param {number} ttlSeconds
 * @returns {Promise<{ acquired: boolean, token: string|null }>}
 */
export async function acquireLock(key, ttlSeconds) {
  const token = crypto.randomUUID();
  const client = getRedisClient();

  if (client && client.status === 'ready') {
    try {
      const res = await client.set(key, token, 'EX', ttlSeconds, 'NX');
      return { acquired: res === 'OK', token: res === 'OK' ? token : null };
    } catch (err) {
      logThrottledError(`LOCK ${key} failed`, err);
    }
  }

  // In-memory fallback
  const now = Date.now();
  const existing = memoryLocks.get(key);
  if (existing && existing.expiresAt > now) {
    return { acquired: false, token: null };
  }
  memoryLocks.set(key, { token, expiresAt: now + ttlSeconds * 1000 });
  return { acquired: true, token };
}

/**
 * Release a lock safely (only if caller still owns the token).
 * @param {string} key
 * @param {string|null} token
 */
export async function releaseLock(key, token) {
  if (!token) return;
  const client = getRedisClient();

  if (client && client.status === 'ready') {
    try {
      await client.eval(RELEASE_LOCK_LUA, 1, key, token);
      return;
    } catch (err) {
      logThrottledError(`UNLOCK ${key} failed`, err);
    }
  }

  const existing = memoryLocks.get(key);
  if (existing && existing.token === token) {
    memoryLocks.delete(key);
  }
}

/**
 * Fixed-window per-user rate limiter (`INCR` + `EXPIRE`).
 * Fail-open: allows traffic if Redis is unavailable.
 * @param {string} key
 * @param {number} limit
 * @param {number} [windowSeconds=60]
 * @returns {Promise<{ allowed: boolean, count: number, limit: number }>}
 */
export async function checkRateLimit(key, limit, windowSeconds = CACHE_TTL.RATE_LIMIT_WINDOW) {
  const client = getRedisClient();
  if (!client || client.status !== 'ready') {
    return { allowed: true, count: 0, limit };
  }

  try {
    const count = await client.incr(key);
    if (count === 1) {
      await client.expire(key, windowSeconds);
    }
    return { allowed: count <= limit, count, limit };
  } catch (err) {
    logThrottledError(`RATELIMIT ${key} failed`, err);
    return { allowed: true, count: 0, limit };
  }
}

/**
 * Telegraf v4 compatible AsyncSessionStore backed by Redis with TTL
 * (fail-open to in-memory Map when Redis is not ready).
 * @param {number} [ttlSeconds=CACHE_TTL.SESSION]
 */
export function createTelegrafRedisSessionStore(ttlSeconds = CACHE_TTL.SESSION) {
  return {
    async get(key) {
      const redisKey = CACHE_KEYS.session(key);
      const cached = await cacheGetJson(redisKey);
      if (cached !== null) return cached;

      const mem = memorySessions.get(key);
      if (!mem) return undefined;
      if (mem.expiresAt <= Date.now()) {
        memorySessions.delete(key);
        return undefined;
      }
      return mem.value;
    },
    async set(key, value) {
      const redisKey = CACHE_KEYS.session(key);
      const storedInRedis = await cacheSetJson(redisKey, value, ttlSeconds);
      if (!storedInRedis) {
        memorySessions.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
      }
    },
    async delete(key) {
      const redisKey = CACHE_KEYS.session(key);
      await cacheDel(redisKey);
      memorySessions.delete(key);
    },
  };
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
  acquireLock,
  releaseLock,
  checkRateLimit,
  createTelegrafRedisSessionStore,
  closeRedis,
};
