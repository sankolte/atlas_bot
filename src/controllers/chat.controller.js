import { getChatResponse } from '../services/ai.service.js';
import { saveMessage } from '../services/message.service.js';
import { getMainMenuKeyboard } from '../bot/bot.js';
import { sanitizeTelegramHtml, stripHtml } from '../utils/html.utils.js';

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
  }
}

export default {
  handleChatMessage,
};
