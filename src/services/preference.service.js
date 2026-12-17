import prisma from '../db/prisma.js';
import { CACHE_KEYS, CACHE_TTL, cacheGetJson, cacheSetJson, cacheDel } from '../cache/redis.js';

/**
 * Fetch userId + preference by Telegram ID (Redis cache-aside with TTL)
 * @param {string|number} telegramId
 * @returns {Promise<{ userId: string, telegramId: string, preference: Object|null } | null>}
 */
export async function getUserWithPreference(telegramId) {
  const strId = String(telegramId);
  const cacheKey = CACHE_KEYS.userPref(strId);

  const cached = await cacheGetJson(cacheKey);
  if (cached) {
    return cached;
  }

  const user = await prisma.user.findUnique({
    where: { telegramId: strId },
    include: { preference: true },
  });

  if (!user) return null;

  const record = {
    userId: user.id,
    telegramId: user.telegramId,
    preference: user.preference,
  };

  await cacheSetJson(cacheKey, record, CACHE_TTL.PREF);
  return record;
}

/**
 * Fetch preference by Telegram ID (backed by Redis cache-aside)
 * @param {string|number} telegramId
 */
export async function getPreference(telegramId) {
  const record = await getUserWithPreference(telegramId);
  return record ? record.preference : null;
}

/**
 * Upsert user and user preference, invalidating cached preference immediately
 * @param {string|number} telegramId
 * @param {Object} data
 */
export async function upsertPreference(telegramId, data) {
  const strId = String(telegramId);

  // Ensure user exists
  const user = await prisma.user.upsert({
    where: { telegramId: strId },
    update: {},
    create: { telegramId: strId },
  });

  const existingPref = await prisma.preference.findUnique({ where: { userId: user.id } });
  const resetLastSent = data.briefingTime !== undefined && existingPref && existingPref.briefingTime !== data.briefingTime;

  // Upsert preference connected to user
  const preference = await prisma.preference.upsert({
    where: { userId: user.id },
    update: {
      occupation: data.occupation ?? undefined,
      interests: data.interests ?? undefined,
      industries: data.industries ?? undefined,
      updateTypes: data.updateTypes ?? undefined,
      briefingTime: data.briefingTime !== undefined ? data.briefingTime : undefined,
      timezone: data.timezone ?? undefined,
      lastBriefingSentDate: resetLastSent ? null : undefined,
      onboardingComplete: data.onboardingComplete ?? true,
    },
    create: {
      userId: user.id,
      occupation: data.occupation || null,
      interests: data.interests || [],
      industries: data.industries || [],
      updateTypes: data.updateTypes || [],
      briefingTime: data.briefingTime || null,
      timezone: data.timezone || 'Asia/Kolkata',
      onboardingComplete: data.onboardingComplete ?? true,
    },
  });

  // Invalidate cache so updated preferences take effect immediately
  await cacheDel(CACHE_KEYS.userPref(strId));

  return preference;
}

/**
 * Validate and update a user's IANA timezone (e.g. "Asia/Kolkata", "America/New_York").
 * Invalidates cached preference immediately.
 * @param {string|number} telegramId
 * @param {string} timezone
 */
export async function updateUserTimezone(telegramId, timezone) {
  const cleanTz = String(timezone || '').trim();
  // Validate IANA timezone via Intl API (throws RangeError if invalid)
  new Intl.DateTimeFormat('en-US', { timeZone: cleanTz }).format(new Date());

  return await upsertPreference(telegramId, { timezone: cleanTz });
}

export default {
  getUserWithPreference,
  getPreference,
  upsertPreference,
  updateUserTimezone,
};
