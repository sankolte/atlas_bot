import config from '../config/env.js';
import { getChatResponse } from '../services/ai.service.js';
import { saveMessage } from '../services/message.service.js';
import { getMainMenuKeyboard } from '../bot/bot.js';
import { withTypingIndicator, replyTelegramHtmlChunked } from '../utils/telegram.utils.js';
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
    // Save incoming user message turn to database (reusing userId to skip user.upsert)
    const savedUserMsg = await saveMessage(telegramId, 'user', userMessage, userId);
    const resolvedUserId = userId || savedUserMsg?.userId || null;

    // Keep Telegram typing indicator refreshed every 4s while AI generates response
    const aiResponse = await withTypingIndicator(ctx, () =>
      getChatResponse(telegramId, userMessage, {
        userId: resolvedUserId,
        preference,
        excludeMessageId: savedUserMsg?.id || null,
      })
    );

    // Save assistant reply turn to database
    await saveMessage(telegramId, 'assistant', aiResponse, resolvedUserId);

    // Reply with automatic 4,096-char chunking, HTML tag balancing, and plain-text fallback
    await replyTelegramHtmlChunked(ctx, aiResponse, getMainMenuKeyboard());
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
