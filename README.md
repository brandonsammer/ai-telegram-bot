<div align="center">

# 🤖 AI Telegram Bot

**Multimodal AI Telegram Bot powered by Google Gemini — answers questions and analyzes photos, multi-file albums, PDF, DOCX, DOC, PPTX, and PPT files on Vercel Serverless.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Google Gemini](https://img.shields.io/badge/AI-Google%20Gemini-4285F4?style=flat-square&logo=google&logoColor=white)](https://ai.google.dev/)
[![Vercel](https://img.shields.io/badge/deploy-Vercel-000000?style=flat-square&logo=vercel&logoColor=white)](https://vercel.com/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![CI](https://github.com/brandonsammer/ai-telegram-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/brandonsammer/ai-telegram-bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v1.0.0-FFB020?style=flat-square)](https://github.com/brandonsammer/ai-telegram-bot/releases/tag/v1.0.0)

English · [Русский](README.ru.md)

</div>

---

## ✨ Features

- **Multimodal attachments** — photos, screenshots, multi-file albums (`media_group_id`), **PDF**, **DOCX**, **DOC** (including ZIP-disguised `.doc`), **PPTX**, and legacy binary **PPT** (OLE2 CFB).
- **Group & DM workflows** — mention `@your_bot` in text or captions, reply to someone else's photo/file while mentioning the bot, reply directly to bot answers for follow-ups, or chat directly in private DMs without `@mention`.
- **Single-step album batching** — batches up to 10 attachments from a Telegram album into a single Gemini call (14 MB inline payload guard).
- **Google Gemini fallback chain** — uses `gemini-4-hydrogen` (with `thinkingLevel: "LOW"`) and automatically falls back to `gemini-3.8-flash` on retryable errors (`429`, `5xx`, timeout). Supports both AI Studio and Vertex AI endpoints.
- **Safe Telegram HTML formatting** — converts Markdown headings, bullets, bold text, inline code, and fenced code blocks to Telegram-safe HTML and splits long replies cleanly at 4,000 characters.
- **Serverless-ready on Vercel** — uses `@vercel/functions` `waitUntil` so Telegram receives `200 OK` fast while Gemini processes in the background, plus a `typing` indicator keep-alive loop.
- **Secret-protected webhook** — validates `X-Telegram-Bot-Api-Secret-Token` on incoming updates and diagnostic probes.
- **Type-safe & tested** — strict TypeScript (`tsc --noEmit`), Vitest unit & handler tests, and GitHub Actions CI across Node 20 and 22.

## 🧠 Architecture

```text
Telegram Update (DM / Group @mention / Reply / Album)
        │  POST /api/webhook  (X-Telegram-Bot-Api-Secret-Token)
        ▼
api/webhook.ts  (Vercel Serverless Function + waitUntil)
        │
        ▼
lib/handler.ts
   ├─ Update deduplication + MediaGroupBuffer (albums up to 10 items)
   ├─ lib/docParser.ts  (PDF, DOCX, DOC, PPTX, PPT, JPEG/PNG)
   ├─ lib/gemini.ts     (gemini-4-hydrogen → gemini-3.8-flash fallback)
   └─ lib/formatting.ts (Markdown → safe Telegram HTML + 4000-char split)
        │
        ▼
Telegram Bot API  →  formatted reply in chat
```

## 🚀 One-Click Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/brandonsammer/ai-telegram-bot&env=TELEGRAM_BOT_TOKEN,GEMINI_API_KEY,TELEGRAM_WEBHOOK_SECRET)

### Manual Deploy

1. Clone and install dependencies:

   ```bash
   git clone https://github.com/brandonsammer/ai-telegram-bot.git
   cd ai-telegram-bot
   npm ci
   ```

2. Copy `.env.example` to `.env` for local reference (never commit `.env`):

   ```bash
   cp .env.example .env
   ```

3. Deploy to Vercel and set environment variables:

   ```bash
   npx vercel --prod
   npx vercel env add TELEGRAM_BOT_TOKEN production
   npx vercel env add GEMINI_API_KEY production
   npx vercel env add TELEGRAM_WEBHOOK_SECRET production
   ```

4. Register your Telegram webhook (replace placeholders with your values):

   ```bash
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{
       "url": "https://<your-project>.vercel.app/api/webhook",
       "secret_token": "<TELEGRAM_WEBHOOK_SECRET>",
       "allowed_updates": ["message"]
     }'
   ```

5. Check health status:

   ```bash
   curl "https://<your-project>.vercel.app/api/webhook"
   ```

   Optional authenticated live probes (pass your webhook secret header):

   ```bash
   curl -H "X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>" \
     "https://<your-project>.vercel.app/api/webhook?probe=1"
   ```

## 🤖 Bot Commands

| Command | Description |
| --- | --- |
| `/start` | Welcome message and usage guide |
| `/help` | Supported file formats and group workflow examples |
| `/solve <question>` | Ask a text-only question (alias: `/ask`) |
| `/cancel` | Reset status notice |

> Tip: In BotFather, run `/setprivacy` → `Disable` if you want the bot to see group messages without needing Reply; otherwise `@bot` mentions and replies already work out of the box.

## 🔐 Environment Variables

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | yes | — | Bot token from [@BotFather](https://t.me/BotFather) |
| `GEMINI_API_KEY` | yes | — | API key from [Google AI Studio](https://aistudio.google.com/apikey) |
| `TELEGRAM_WEBHOOK_SECRET` | recommended | — | Random secret verified via `X-Telegram-Bot-Api-Secret-Token` |
| `BOT_USERNAME` | no | auto (`getMe`) | Bot username without `@` (skips extra `getMe` call) |
| `BOT_ID` | no | auto (`getMe`) | Numeric bot ID (skips extra `getMe` call) |
| `GEMINI_MODEL` | no | `gemini-4-hydrogen` | Primary Gemini model |
| `GEMINI_FALLBACK_MODEL` | no | `gemini-3.8-flash` | Fallback Gemini model on `429`/`5xx`/timeout |
| `GEMINI_VERTEXAI` | no | `false` | Set `true` to use Vertex AI endpoint |
| `MAX_FILE_MB` | no | `18` | Maximum downloadable attachment size in MB |

## 🧪 Testing & Checks

```bash
npm run typecheck
npm test
```

## 📁 Project Structure

```text
api/
  webhook.ts           Vercel Serverless Function (GET health/probe, POST Telegram updates)
lib/
  config.ts            Environment config loader & validation
  docParser.ts         Parsers for PDF, DOCX, DOC, PPTX, PPT, and images
  formatting.ts        Mention detection, safe Telegram HTML converter, message splitter
  gemini.ts            Google Gemini REST client with retry & fallback chain
  handler.ts           Update router, album batching, typing keep-alive, error delivery
  mediaGroupBuffer.ts  In-memory debounce buffer for Telegram media_group_id albums
  telegram.ts          Minimal Telegram Bot API client & chunked reply helper
  types.d.ts           Ambient module declarations
tests/
  bot.test.ts          Vitest unit & integration tests
.github/workflows/
  ci.yml               GitHub Actions CI (Node 20 & 22)
```

## 📄 License

[MIT](LICENSE) © 2026 [brandonsammer](https://github.com/brandonsammer)

---

<div align="center">
  <sub>If this project saved you time, please consider giving it a ⭐ on GitHub!</sub>
</div>
