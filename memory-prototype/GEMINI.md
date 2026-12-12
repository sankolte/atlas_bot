# Atlas AI — Agentic Memory Prototype Rules (`memory-prototype/`)

These rules govern all design discussions, prototyping, and implementation inside `memory-prototype/` so the prototype stays aligned with the parent **Atlas AI** (`telegram_bot`) codebase while remaining 100% isolated.

---

## 1. Parent Codebase Alignment (`telegram_bot` / Atlas AI)

When designing memory schemas, services, prompts, or interfaces in `memory-prototype/`, stay aligned with the parent project:

- **Runtime & Language**: Node.js (`v22`), **ESM (`"type": "module"`)**, plain **JavaScript** (no TypeScript).
- **Parent Stack**:
  - Bot & Web: `telegraf` (polling mode), `express`
  - Database & ORM: `@prisma/client` + `prisma` (PostgreSQL / Neon)
  - Production LLM (untouched): `openai` (`gpt-4o-mini` in `src/services/ai.service.js`)
  - Scheduling & Integrations: `node-cron`, `axios`, `rss-parser`, `@notionhq/client`, `dotenv`
- **Core Domain & Data Models (`prisma/schema.prisma`)**:
  - `User`: `id` (UUID), `telegramId` (unique string — primary user identifier across services), `createdAt`
  - `Preference`: `userId`, `occupation`, `interests` (Json), `industries` (Json), `updateTypes` (Json), `briefingTime` (`"HH:mm"` or `null`), `lastBriefingSentDate`, `notionApiKey`, `notionDatabaseId`, `onboardingComplete`
  - `Message`: `userId`, `role` (`"user" | "assistant"`), `content`, `createdAt`
  - `NewsItem`: `title`, `summary`, `company`, `category`, `sourceUrl` (unique), `publishedAt`, `createdAt`
  - `UserFeed`: `userId`, `feedUrl`, `title`
- **Current Chat Pipeline (`src/controllers/chat.controller.js` -> `src/services/ai.service.js`)**:
  - `handleChatMessage` saves the user message (`message.service.js`), calls `getChatResponse(telegramId, userMessage)`, saves the assistant reply, and sends Telegram HTML via `sanitizeTelegramHtml()`.
  - `getChatResponse` loads `Preference`, last 20 `Message` rows (oldest-first), and last 3 days / 15 `NewsItem` rows (`news.service.js`), builds the prompt with `buildSystemPrompt(preference, newsItems)`, and calls OpenAI.
  - `generatePersonalizedBriefing(preference)` uses the same `buildSystemPrompt` + `NewsItem` context for on-demand `/briefing` and scheduled `briefing.job.js`.
- **Integration Compatibility**:
  - Match Node.js ESM plain JS conventions and `src/services/*.service.js` async function/module style.
  - Scope user-facing memory operations by `userId` / `telegramId` (string/number normalized with `String(telegramId)`).
  - Keep storage behind a clean async adapter interface so the prototype can later map cleanly to Prisma / PostgreSQL (`pgvector` or JSON/vector columns) without rewriting core memory logic.

---

## 2. Strict Isolation Rules

- **DO NOT** modify, delete, or refactor any existing files outside `memory-prototype/`.
- Keep all dependencies (`memory-prototype/package.json`), environment variables (`memory-prototype/.env`), config files, data stores, and test scripts **100% self-contained** inside `memory-prototype/`.
- Always resolve `.env` explicitly to `memory-prototype/.env` (e.g., `dotenv.config({ path: ..., override: true })`) so the prototype never reads or mutates the root `telegram_bot/.env`.

---

## 3. Tech Stack & Google AI Studio Free-Tier Constraints

- **Official SDK**: Use `@google/genai` (Node.js ESM). **Never** use the deprecated `@google/generative-ai` package.
- **API Key**: Load `GEMINI_API_KEY` exclusively from `memory-prototype/.env`.
- **Default LLM**: Use `gemini-3.5-flash-lite` (~15 RPM / ~500 RPD free quota) for memory extraction, summarization, and retrieval reasoning (allow override via `GEMINI_MODEL` in `memory-prototype/.env`).
- **Embeddings Model**: Use `gemini-embedding-001` (allow override via `GEMINI_EMBEDDING_MODEL` in `memory-prototype/.env`).
- **Mandatory Batching**: Always batch texts into a single `embedContent` request (`contents: [...]`) whenever embedding multiple items; **never** call the embedding API inside per-item loops.
- **Rate-Limit Protection (`429 RESOURCE_EXHAUSTED`)**:
  - Wrap all LLM and embedding calls in clean retry logic with **exponential backoff + jitter** for `429` (and transient `503`) responses, honoring any server-returned retry delay.
  - Avoid wasteful multi-call chains per user turn; design prompts and consolidation flows to stay within Free-Tier RPM/RPD limits.

---

## 4. User-Led Design & Collaboration Rules

- **The user is designing the Agentic Memory architecture themselves.**
- **DO NOT** design, scaffold, or write memory system modules, schemas, or files unprompted.
- Discuss architecture trade-offs, critique ideas against the Atlas AI codebase and Gemini Free-Tier constraints, and only write code for the specific module or step the user explicitly asks to build.
