import { sanitizeTelegramHtml, splitTelegramMessage, stripHtml } from './html.utils.js';

/**
 * Run an async operation while refreshing Telegram's "typing..." indicator every 4 seconds
 * (Telegram automatically clears typing status after 5 seconds).
 * @template T
 * @param {import('telegraf').Context} ctx
 * @param {() => Promise<T>} fn
 * @param {number} [intervalMs=4000]
 * @returns {Promise<T>}
 */
export async function withTypingIndicator(ctx, fn, intervalMs = 4000) {
  const sendTyping = () => ctx.sendChatAction('typing').catch(() => {});
  await sendTyping();
  const timer = setInterval(sendTyping, intervalMs);
  timer.unref?.();

  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

/**
 * Reply to a Telegram user with HTML, automatically chunking messages over 3,900 chars
 * (under Telegram's 4,096-char hard limit) and balancing HTML tags per chunk.
 * Attaches `finalExtra` (e.g., menu keyboard) only to the final chunk.
 * @param {import('telegraf').Context} ctx
 * @param {string} rawHtml
 * @param {Object} [finalExtra={}]
 */
export async function replyTelegramHtmlChunked(ctx, rawHtml, finalExtra = {}) {
  const chunks = splitTelegramMessage(rawHtml, 3900);

  for (let i = 0; i < chunks.length; i++) {
    const isLast = i === chunks.length - 1;
    const extra = isLast ? finalExtra : {};
    const sanitized = sanitizeTelegramHtml(chunks[i]);

    await ctx.replyWithHTML(sanitized, extra).catch(async (err) => {
      console.warn('[TelegramUtils] HTML reply warning, sending plain text fallback:', err.message);
      await ctx.reply(stripHtml(sanitized), extra);
    });
  }
}

/**
 * Proactively send an HTML message via `bot.telegram.sendMessage` with automatic 4,096-char chunking.
 * @param {import('telegraf').Telegram} telegram
 * @param {string|number} chatId
 * @param {string} rawHtml
 */
export async function sendTelegramHtmlChunked(telegram, chatId, rawHtml) {
  const chunks = splitTelegramMessage(rawHtml, 3900);

  for (const chunk of chunks) {
    const sanitized = sanitizeTelegramHtml(chunk);
    await telegram.sendMessage(chatId, sanitized, { parse_mode: 'HTML' }).catch(async (err) => {
      console.warn('[TelegramUtils] HTML sendMessage warning, sending plain text fallback:', err.message);
      await telegram.sendMessage(chatId, stripHtml(sanitized));
    });
  }
}

export default {
  withTypingIndicator,
  replyTelegramHtmlChunked,
  sendTelegramHtmlChunked,
};
