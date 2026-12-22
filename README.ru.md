<div align="center">

# 🤖 AI Telegram Bot

**Мультимодальный ИИ-бот для Telegram на базе Google Gemini — отвечает на вопросы и разбирает фото, альбомы, PDF, DOCX, DOC, PPTX и PPT на Vercel Serverless.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Google Gemini](https://img.shields.io/badge/AI-Google%20Gemini-4285F4?style=flat-square&logo=google&logoColor=white)](https://ai.google.dev/)
[![Vercel](https://img.shields.io/badge/deploy-Vercel-000000?style=flat-square&logo=vercel&logoColor=white)](https://vercel.com/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![CI](https://github.com/brandonsammer/ai-telegram-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/brandonsammer/ai-telegram-bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v1.0.0-FFB020?style=flat-square)](https://github.com/brandonsammer/ai-telegram-bot/releases/tag/v1.0.0)

[English](README.md) · Русский

</div>

---

## ✨ Возможности

- **Работа с вложениями** — фото, скриншоты, альбомы (`media_group_id`), **PDF**, **DOCX**, **DOC** (включая ZIP-файлы с расширением `.doc`), **PPTX** и бинарный **PPT** (OLE2 CFB).
- **Удобный сценарий в беседах и личке** — упоминание `@your_bot` в тексте или подписи к файлу, ответ (Reply) на чужое фото/документ с упоминанием бота, продолжение диалога через Reply и работа в ЛС без `@mention`.
- **Пакетная обработка альбомов** — объединяет до 10 файлов из одного альбома в один запрос к Gemini (защита от превышения 14 МБ inline payload).
- **Резервная цепочка Google Gemini** — основная модель `gemini-4-hydrogen` (`thinkingLevel: "LOW"`) и автоматический переход на `gemini-3.8-flash` при `429`/`5xx`/таймауте. Поддерживает и AI Studio, и Vertex AI.
- **Безопасное HTML-форматирование** — переводит Markdown (заголовки, списки, жирный текст, блоки кода) в безопасный Telegram HTML и режет длинные ответы по 4 000 символов.
- **Серверлесс на Vercel** — `waitUntil` из `@vercel/functions` для быстрого `200 OK` в Telegram и фоновый `typing` индикатор.
- **Защита вебхука** — проверка заголовка `X-Telegram-Bot-Api-Secret-Token`.
- **Типизация и тесты** — строгий TypeScript, тесты на Vitest и GitHub Actions CI на Node 20 и 22.

## 🚀 Быстрый старт и деплой на Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/brandonsammer/ai-telegram-bot&env=TELEGRAM_BOT_TOKEN,GEMINI_API_KEY,TELEGRAM_WEBHOOK_SECRET)

```bash
git clone https://github.com/brandonsammer/ai-telegram-bot.git
cd ai-telegram-bot
npm ci
cp .env.example .env
```

Заполните `.env` (он добавлен в `.gitignore`, секреты в репозиторий не попадают) и задеплойте на Vercel:

```bash
npx vercel --prod
npx vercel env add TELEGRAM_BOT_TOKEN production
npx vercel env add GEMINI_API_KEY production
npx vercel env add TELEGRAM_WEBHOOK_SECRET production
```

Подключите вебхук Telegram (подставьте свои значения):

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://<your-project>.vercel.app/api/webhook",
    "secret_token": "<TELEGRAM_WEBHOOK_SECRET>",
    "allowed_updates": ["message"]
  }'
```

## 🤖 Команды бота

| Команда | Описание |
| --- | --- |
| `/start` | Приветствие и краткая инструкция |
| `/help` | Поддерживаемые форматы и примеры использования в группах |
| `/solve <вопрос>` | Текстовый запрос к ИИ (алиас: `/ask`) |
| `/cancel` | Проверка, что нет зависших ожиданий |

## 🔐 Переменные окружения

| Переменная | Обязательна | По умолчанию | Назначение |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | да | — | Токен бота от [@BotFather](https://t.me/BotFather) |
| `GEMINI_API_KEY` | да | — | Ключ из [Google AI Studio](https://aistudio.google.com/apikey) |
| `TELEGRAM_WEBHOOK_SECRET` | рекомендуется | — | Секрет для проверки заголовка `X-Telegram-Bot-Api-Secret-Token` |
| `BOT_USERNAME` | нет | авто (`getMe`) | Юзернейм бота без `@` |
| `BOT_ID` | нет | авто (`getMe`) | Числовой ID бота |
| `GEMINI_MODEL` | нет | `gemini-4-hydrogen` | Основная модель Gemini |
| `GEMINI_FALLBACK_MODEL` | нет | `gemini-3.8-flash` | Резервная модель при `429`/`5xx`/таймауте |
| `GEMINI_VERTEXAI` | нет | `false` | `true` для использования эндпоинта Vertex AI |
| `MAX_FILE_MB` | нет | `18` | Максимальный размер скачиваемого файла (МБ) |

## 🧪 Проверки и тесты

```bash
npm run typecheck
npm test
```

## 📄 Лицензия

[MIT](LICENSE) © 2026 [brandonsammer](https://github.com/brandonsammer)

---

<div align="center">
  <sub>Если проект оказался полезным — поставьте ⭐ на GitHub!</sub>
</div>
