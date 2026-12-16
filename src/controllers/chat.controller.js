import config from '../config/env.js';
import { getChatResponse } from '../services/ai.service.js';
import { saveMessage } from '../services/message.service.js';
import { getMainMenuKeyboard } from '../bot/bot.js';
import { sanitizeTelegramHtml, stripHtml } from '../utils/html.utils.js';
import {
  CACHE_KEYS,
  CACHE_TTL,
  acquireLock,
  releaseLock,
  checkRateLimit,
} from '../cache/redis.js';

/**
 * Handle incoming text messages for onboarded users
 * @param {import('telegraf').Context} ctx
 */
export async function handleChatMessage(ctx) {
  if (!ctx.message || !ctx.message.text) return;

  const userMessage = ctx.message.text.trim();

  // Ignore commands like /start or /help here
  if (userMessage.startsWith('/')) return;

  const telegramId = ctx.from.id;
  const userId = ctx.state?.userId || null;
  const preference = ctx.state?.preference || null;

  // 1. Per-user rate limit (fail-open if Redis is unavailable)
  const rl = await checkRateLimit(
    CACHE_KEYS.chatRateLimit(telegramId),
    config.chatRateLimitPerMin,
    CACHE_TTL.RATE_LIMIT_WINDOW
  );
  if (!rl.allowed) {
    await ctx.reply('⏳ You are sending messages a bit too fast — please wait a few seconds and try again.');
    return;
  }

  // 2. Per-user in-flight lock to prevent overlapping LLM calls & history race conditions
  const lockKey = CACHE_KEYS.chatLock(telegramId);
  const lock = await acquireLock(lockKey, CACHE_TTL.CHAT_LOCK);
  if (!lock.acquired) {
    await ctx.reply('⏳ Still finishing your previous question — give me a second!');
    return;
  }

  try {
    // Show typing status in Telegram while AI processes response
    await ctx.sendChatAction('typing').catch(() => {});

    // Save incoming user message turn to database (reusing userId to skip user.upsert)
    const savedUserMsg = await saveMessage(telegramId, 'user', userMessage, userId);
    const resolvedUserId = userId || savedUserMsg?.userId || null;

    // Generate AI response with cached context (excluding just-saved user message to avoid duplication)
    const aiResponse = await getChatResponse(telegramId, userMessage, {
      userId: resolvedUserId,
      preference,
      excludeMessageId: savedUserMsg?.id || null,
    });

    // Save assistant reply turn to database
    await saveMessage(telegramId, 'assistant', aiResponse, resolvedUserId);

    // Reply to user on Telegram with HTML parsing and persistent menu bar
    const sanitizedResponse = sanitizeTelegramHtml(aiResponse);
    await ctx.replyWithHTML(sanitizedResponse, getMainMenuKeyboard()).catch(async (err) => {
      // Fallback if HTML tag parsing fails
      console.warn('[ChatController] HTML parsing warning, sending clean fallback:', err.message);
      await ctx.reply(stripHtml(sanitizedResponse), getMainMenuKeyboard());
    });
  } catch (error) {
    console.error('[ChatController] Error processing chat message:', error);
    await ctx.reply('⚠️ Sorry, I encountered an error answering your question. Please try again.');
  } finally {
    await releaseLock(lockKey, lock.token);
  }
}

export default {
  handleChatMessage,
};
