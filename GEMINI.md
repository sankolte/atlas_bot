# Atlas AI (`telegram_bot`) — Workspace Rules

## Project Context
- **Atlas AI** is a personalized finance news Telegram bot built with **Node.js (v22, ESM `"type": "module"`, plain JavaScript)**, **Telegraf** (polling), **Express**, **Prisma ORM** (PostgreSQL/Neon), **OpenAI** (`gpt-4o-mini`), and **node-cron**.
- Key files: `prisma/schema.prisma` (`User`, `Preference`, `UserFeed`, `Message`, `NewsItem`), `src/bot/bot.js`, `src/controllers/chat.controller.js`, `src/services/ai.service.js`, `src/services/message.service.js`, `src/services/news.service.js`, `src/services/preference.service.js`, `src/services/rss.service.js`, `src/services/notion.service.js`, `src/jobs/fetchNews.job.js`, `src/jobs/briefing.job.js`.

## Working Inside `memory-prototype/`
- Any Agentic Memory prototyping happens **strictly inside `memory-prototype/`**.
- **DO NOT** modify, delete, or refactor any existing files outside `memory-prototype/` unless the user explicitly instructs an integration phase.
- **DO NOT** build or scaffold memory code unprompted—the user is designing the memory system themselves.

@[Memory Prototype Rules](./memory-prototype/GEMINI.md)
