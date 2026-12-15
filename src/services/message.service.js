import prisma from '../db/prisma.js';

/**
 * Save a message turn (user or assistant) to the database.
 * Pass `userId` when already known to skip redundant `user.upsert` queries.
 * @param {string|number} telegramId
 * @param {'user'|'assistant'} role
 * @param {string} content
 * @param {string|null} [userId=null]
 */
export async function saveMessage(telegramId, role, content, userId = null) {
  let resolvedUserId = userId;

  if (!resolvedUserId) {
    const strId = String(telegramId);
    const user = await prisma.user.upsert({
      where: { telegramId: strId },
      update: {},
      create: { telegramId: strId },
    });
    resolvedUserId = user.id;
  }

  return await prisma.message.create({
    data: {
      userId: resolvedUserId,
      role,
      content,
    },
  });
}

/**
 * Get recent conversation history for a user, ordered chronologically (oldest-first).
 * Pass `userId` when already known to skip redundant `user.findUnique` queries.
 * @param {string|number} telegramId
 * @param {number} [limit=20]
 * @param {string|null} [userId=null]
 * @param {Object} [options]
 * @param {string|null} [options.excludeMessageId=null]
 */
export async function getRecentMessages(telegramId, limit = 20, userId = null, options = {}) {
  let resolvedUserId = userId;

  if (!resolvedUserId) {
    const strId = String(telegramId);
    const user = await prisma.user.findUnique({
      where: { telegramId: strId },
      select: { id: true },
    });
    if (!user) return [];
    resolvedUserId = user.id;
  }

  const where = {
    userId: resolvedUserId,
    ...(options.excludeMessageId ? { id: { not: options.excludeMessageId } } : {}),
  };

  const messages = await prisma.message.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  // Reverse so history flows oldest-to-newest for LLM context
  return messages.reverse();
}

export default {
  saveMessage,
  getRecentMessages,
};
