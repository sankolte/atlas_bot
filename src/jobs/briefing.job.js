import cron from 'node-cron';
import config from '../config/env.js';
import prisma from '../db/prisma.js';
import bot from '../bot/bot.js';
import { generatePersonalizedBriefing } from '../services/ai.service.js';
import { saveMessage } from '../services/message.service.js';
import { sendTelegramHtmlChunked } from '../utils/telegram.utils.js';
import { runWithConcurrency } from '../utils/concurrency.utils.js';
import {
  CACHE_KEYS,
  CACHE_TTL,
  acquireLock,
  releaseLock,
  cacheSetJson,
  cacheDel,
} from '../cache/redis.js';

function formatTimeAndDateInZone(date, tz) {
  const safeTz = tz || 'Asia/Kolkata';
  try {
    const currentTimeStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);

    const currentDateStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);

    return { tz: safeTz, currentTimeStr, currentDateStr };
  } catch {
    return formatTimeAndDateInZone(date, 'Asia/Kolkata');
  }
}

/**
 * Deliver a single user's scheduled briefing with distributed lock protection.
 * Marks `lastBriefingSentDate` ONLY AFTER Telegram delivery succeeds so failures can retry.
 */
async function deliverUserBriefing(pref) {
  if (!pref.user || !pref.user.telegramId) return { skipped: true };

  const telegramId = pref.user.telegramId;
  const lockKey = CACHE_KEYS.briefingLock(pref.userId);
  const lock = await acquireLock(lockKey, CACHE_TTL.BRIEFING_LOCK);

  if (!lock.acquired) {
    console.log(`[Briefing Job] Skipping user ${telegramId} — briefing already in progress.`);
    return { skipped: true };
  }

  try {
    console.log(`[Briefing Job] 🚀 Sending daily briefing to Telegram user: ${telegramId} (${pref.timezone || 'Asia/Kolkata'})`);

    // Generate AI briefing and send with 4,096-char safe HTML chunking
    const briefingContent = await generatePersonalizedBriefing(pref);
    await sendTelegramHtmlChunked(bot.telegram, telegramId, briefingContent);

    // Cache delivered briefing (24h) so /exportnotion can export it with 0 extra OpenAI calls
    await cacheSetJson(
      CACHE_KEYS.lastBriefing(telegramId),
      { content: briefingContent, generatedAt: new Date().toISOString() },
      CACHE_TTL.LAST_BRIEFING
    );

    // Mark sent ONLY after Telegram delivery succeeds (prevents silent loss on OpenAI/Telegram errors)
    await prisma.preference.update({
      where: { id: pref.id },
      data: { lastBriefingSentDate: new Date() },
    });
    await cacheDel(CACHE_KEYS.userPref(telegramId));

    // Save assistant briefing to message history database (reusing pref.userId)
    await saveMessage(telegramId, 'assistant', briefingContent, pref.userId);
    console.log(`[Briefing Job] ✅ Successfully delivered briefing to user: ${telegramId}`);
    return { delivered: true };
  } catch (err) {
    console.error(`[Briefing Job] ❌ Error delivering briefing to user ${telegramId}:`, err);
    throw err;
  } finally {
    await releaseLock(lockKey, lock.token);
  }
}

/**
 * Check and send scheduled daily briefings across all active user timezones
 * using a bounded concurrency worker pool.
 */
export async function sendScheduledBriefings() {
  const now = new Date();

  try {
    // 1. Find distinct timezones among users with scheduled briefings enabled
    const tzRows = await prisma.preference.findMany({
      where: {
        onboardingComplete: true,
        briefingTime: { not: null },
      },
      distinct: ['timezone'],
      select: { timezone: true },
    });

    if (tzRows.length === 0) return;

    const tzMetaMap = new Map();
    const matchConditions = [];

    for (const row of tzRows) {
      const tz = row.timezone || 'Asia/Kolkata';
      const meta = formatTimeAndDateInZone(now, tz);
      tzMetaMap.set(tz, meta);
      matchConditions.push({
        timezone: tz,
        briefingTime: meta.currentTimeStr,
      });
    }

    // 2. Query only users whose (timezone, briefingTime) matches right now
    const candidates = await prisma.preference.findMany({
      where: {
        onboardingComplete: true,
        OR: matchConditions,
      },
      include: {
        user: true,
      },
    });

    // 3. Filter out users who already received a briefing today in their own timezone
    const eligiblePreferences = candidates.filter((pref) => {
      if (!pref.lastBriefingSentDate) return true;
      const tz = pref.timezone || 'Asia/Kolkata';
      const meta = tzMetaMap.get(tz) || formatTimeAndDateInZone(now, tz);
      const lastSentMeta = formatTimeAndDateInZone(new Date(pref.lastBriefingSentDate), tz);
      return lastSentMeta.currentDateStr !== meta.currentDateStr;
    });

    // 4. Clear logging on every 1-minute tick for Render live log visibility
    const summaryZones = Array.from(tzMetaMap.values())
      .map((m) => `${m.tz}=${m.currentTimeStr}`)
      .join(', ');
    console.log(
      `[Briefing Job] Tick (${summaryZones}) | Candidates: ${candidates.length} | Eligible: ${eligiblePreferences.length}`
    );

    if (eligiblePreferences.length === 0) return;

    // 5. Bounded concurrency pool with gentle pacing to respect OpenAI RPM & Telegram 30 msg/sec cap
    await runWithConcurrency(
      eligiblePreferences,
      config.briefingConcurrency,
      (pref) => deliverUserBriefing(pref),
      { delayBetweenMs: 100 }
    );
  } catch (error) {
    console.error('[Briefing Job] Error running scheduled briefings:', error);
  }
}

/**
 * Initialize briefing cron job running every minute
 */
export function initBriefingJob() {
  console.log('[Briefing Job] Initializing scheduled briefing cron job (every minute: * * * * *)...');

  const task = cron.schedule('* * * * *', async () => {
    await sendScheduledBriefings();
  });

  return task;
}

export default initBriefingJob;
