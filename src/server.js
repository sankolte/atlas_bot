import express from 'express';
import config from './config/env.js';
import bot from './bot/bot.js';
import initNewsFetchJob from './jobs/fetchNews.job.js';
import initBriefingJob from './jobs/briefing.job.js';
import prisma from './db/prisma.js';
import { closeRedis } from './cache/redis.js';

const app = express();
app.use(express.json());

app.get('/health', (req, res) => {
  res.status(200).send('ok');
});

const PORT = config.port || 3000;
let newsTask = null;
let briefingTask = null;

const server = app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);

  // Initialize background cron jobs
  newsTask = initNewsFetchJob();
  briefingTask = initBriefingJob();

  try {
    await bot.launch();
    console.log('Atlas Telegram bot launched successfully (polling mode)');
  } catch (err) {
    console.error('Failed to launch Telegram bot:', err);
  }
});

// Graceful shutdown for clean restarts & deployments
async function shutdown(signal) {
  console.log(`[Server] Received ${signal}, shutting down gracefully...`);
  try {
    newsTask?.stop();
    briefingTask?.stop();
    bot.stop(signal);
  } catch (err) {
    console.warn('[Server] Bot/cron stop warning:', err.message);
  }

  server.close(async () => {
    await closeRedis();
    await prisma.$disconnect();
    process.exit(0);
  });

  // Safety fallback if server.close hangs on open keep-alive sockets
  setTimeout(async () => {
    await closeRedis();
    await prisma.$disconnect();
    process.exit(0);
  }, 5000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

export default app;
