import axios from 'axios';
import config from '../config/env.js';
import prisma from '../db/prisma.js';
import { CACHE_KEYS, CACHE_TTL, cacheGetJson, cacheSetJson, cacheDel } from '../cache/redis.js';

/**
 * Fetch latest financial news from Marketaux API and batch-insert deduped items into DB
 */
export async function fetchLatestNews() {
  const apiKey = config.newsApiKey;

  if (!apiKey || apiKey.includes('your_') || apiKey.includes('here')) {
    console.warn('[NewsService] NEWS_API_KEY is not configured in .env. Skipping news fetch.');
    return { fetched: 0, inserted: 0 };
  }

  try {
    const response = await axios.get('https://api.marketaux.com/v1/news/all', {
      params: {
        language: 'en',
        must_have_entities: true,
        filter_entities: true,
        limit: 50,
        api_token: apiKey,
      },
      timeout: 10000,
    });

    const articles = response.data?.data || [];
    const seenUrls = new Set();
    const records = [];

    for (const article of articles) {
      const url = article.url;
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);

      const companyName =
        article.entities && article.entities.length > 0
          ? article.entities[0].name
          : null;

      const categoryName =
        article.categories && article.categories.length > 0
          ? String(article.categories[0])
          : article.entities && article.entities.length > 0 && article.entities[0].industry
          ? article.entities[0].industry
          : 'Finance';

      records.push({
        title: article.title || 'Untitled Financial News',
        summary: article.description || article.snippet || article.title || '',
        company: companyName,
        category: categoryName,
        sourceUrl: url,
        feedUrl: null, // Global Marketaux news
        publishedAt: article.published_at ? new Date(article.published_at) : new Date(),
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

    if (insertedCount > 0) {
      await cacheDel(CACHE_KEYS.globalNews(3, 15));
    }

    console.log(`[NewsService] Ingestion complete. Total fetched: ${articles.length}, Newly inserted: ${insertedCount}`);
    return { fetched: articles.length, inserted: insertedCount };
  } catch (error) {
    console.error('[NewsService] Error fetching news:', error.response?.data || error.message);
    return { fetched: 0, inserted: 0, error: error.message };
  }
}

/**
 * Prune NewsItem rows older than retentionDays to prevent unbounded table growth
 * @param {number} [retentionDays]
 */
export async function pruneOldNews(retentionDays = config.newsRetentionDays) {
  const days = Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : 14;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);

  try {
    const result = await prisma.newsItem.deleteMany({
      where: {
        publishedAt: { lt: cutoff },
      },
    });
    if (result.count > 0) {
      console.log(`[NewsService] Pruned ${result.count} news items older than ${days} days.`);
    }
    return result.count;
  } catch (error) {
    console.error('[NewsService] Error pruning old news:', error.message);
    return 0;
  }
}

/**
 * Get recent news items for prompt context (global news + user's subscribed RSS feeds only).
 * Global-only queries are cached in Redis with TTL.
 * @param {number} [days=3]
 * @param {number} [limit=15]
 * @param {string[]|null} [userFeedUrls=null]
 */
export async function getRecentNews(days = 3, limit = 15, userFeedUrls = null) {
  const hasCustomFeeds = Array.isArray(userFeedUrls) && userFeedUrls.length > 0;

  if (!hasCustomFeeds) {
    const cacheKey = CACHE_KEYS.globalNews(days, limit);
    const cached = await cacheGetJson(cacheKey);
    if (cached) {
      return cached;
    }

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);

    const items = await prisma.newsItem.findMany({
      where: {
        publishedAt: { gte: cutoff },
        feedUrl: null,
      },
      orderBy: { publishedAt: 'desc' },
      take: limit,
    });

    await cacheSetJson(cacheKey, items, CACHE_TTL.GLOBAL_NEWS);
    return items;
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);

  return await prisma.newsItem.findMany({
    where: {
      publishedAt: { gte: cutoff },
      OR: [
        { feedUrl: null },
        { feedUrl: { in: userFeedUrls } },
      ],
    },
    orderBy: { publishedAt: 'desc' },
    take: limit,
  });
}

export default {
  fetchLatestNews,
  pruneOldNews,
  getRecentNews,
};
