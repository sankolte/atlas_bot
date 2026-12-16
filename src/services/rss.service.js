import Parser from 'rss-parser';
import config from '../config/env.js';
import prisma from '../db/prisma.js';
import { CACHE_KEYS, CACHE_TTL, cacheGetJson, cacheSetJson, cacheDel } from '../cache/redis.js';
import { runWithConcurrency } from '../utils/concurrency.utils.js';

const parser = new Parser({ timeout: 10000 });

/**
 * Fetch and batch-ingest articles from a single RSS feed URL (tagged by feedUrl for user isolation)
 * @param {string} feedUrl
 */
export async function fetchRssFeed(feedUrl) {
  try {
    const feed = await parser.parseURL(feedUrl);
    const items = feed.items || [];
    const seenUrls = new Set();
    const records = [];

    for (const item of items) {
      const url = item.link || item.guid;
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);

      records.push({
        title: item.title || 'RSS Financial News',
        summary: item.contentSnippet || item.content || item.title || '',
        category: feed.title || 'RSS Feed',
        sourceUrl: url,
        feedUrl,
        publishedAt: item.isoDate ? new Date(item.isoDate) : new Date(),
      });
    }

    let insertedCount = 0;
    if (records.length > 0) {
      const result = await prisma.newsItem.createMany({
        data: records,
        skipDuplicates: true,
      });
      insertedCount = result.count;
    }

    return { title: feed.title, inserted: insertedCount, total: items.length };
  } catch (error) {
    console.error(`[RssService] Error fetching feed ${feedUrl}:`, error.message);
    throw error;
  }
}

/**
 * Add a custom RSS feed for a user and invalidate cached feed list
 * @param {string|number} telegramId
 * @param {string} feedUrl
 */
export async function addUserFeed(telegramId, feedUrl) {
  const strId = String(telegramId);

  const user = await prisma.user.findUnique({
    where: { telegramId: strId },
    select: { id: true },
  });

  if (!user) throw new Error('User not found');

  // Verify feed works and ingest initial articles
  const feedData = await fetchRssFeed(feedUrl);

  const feedRecord = await prisma.userFeed.upsert({
    where: {
      userId_feedUrl: {
        userId: user.id,
        feedUrl,
      },
    },
    update: { title: feedData.title },
    create: {
      userId: user.id,
      feedUrl,
      title: feedData.title || feedUrl,
    },
  });

  await cacheDel(CACHE_KEYS.userFeeds(user.id));

  return { feed: feedRecord, insertedArticles: feedData.inserted };
}

/**
 * Get cached list of subscribed RSS feed URLs for a userId
 * @param {string} userId
 * @returns {Promise<string[]>}
 */
export async function getUserFeedUrls(userId) {
  if (!userId) return [];
  const cacheKey = CACHE_KEYS.userFeeds(userId);
  const cached = await cacheGetJson(cacheKey);
  if (Array.isArray(cached)) {
    return cached;
  }

  const feeds = await prisma.userFeed.findMany({
    where: { userId },
    select: { feedUrl: true },
  });

  const urls = feeds.map((f) => f.feedUrl);
  await cacheSetJson(cacheKey, urls, CACHE_TTL.USER_FEEDS);
  return urls;
}

/**
 * Get all registered custom feeds for a user
 * @param {string|number} telegramId
 */
export async function getUserFeeds(telegramId) {
  const strId = String(telegramId);
  const user = await prisma.user.findUnique({
    where: { telegramId: strId },
    include: { feeds: true },
  });

  return user ? user.feeds : [];
}

/**
 * Remove a custom RSS feed for a user and invalidate cached feed list
 * @param {string|number} telegramId
 * @param {string} feedId
 */
export async function removeUserFeed(telegramId, feedId) {
  const strId = String(telegramId);
  const user = await prisma.user.findUnique({
    where: { telegramId: strId },
    select: { id: true },
  });

  if (!user) return false;

  await prisma.userFeed.deleteMany({
    where: {
      id: feedId,
      userId: user.id,
    },
  });

  await cacheDel(CACHE_KEYS.userFeeds(user.id));
  return true;
}

/**
 * Ingest all unique user-added custom RSS feeds across the system using a bounded concurrency pool
 */
export async function fetchAllUserFeeds() {
  const feeds = await prisma.userFeed.findMany({
    distinct: ['feedUrl'],
    select: { feedUrl: true },
  });
  console.log(`[RssService] Ingesting ${feeds.length} unique custom user RSS feeds (concurrency=${config.rssConcurrency})...`);

  let totalInserted = 0;
  await runWithConcurrency(feeds, config.rssConcurrency, async (feed) => {
    try {
      const res = await fetchRssFeed(feed.feedUrl);
      totalInserted += res.inserted;
    } catch (e) {
      console.warn(`[RssService] Failed feed ${feed.feedUrl}:`, e.message);
    }
  });

  return totalInserted;
}

export default {
  fetchRssFeed,
  addUserFeed,
  getUserFeedUrls,
  getUserFeeds,
  removeUserFeed,
  fetchAllUserFeeds,
};
