// TypeScript | lib/config.ts | ai-telegram-bot

export interface Settings {
  telegramBotToken: string;
  telegramWebhookSecret?: string;
  botId?: number;
  botUsername?: string;
  geminiApiKey: string;
  geminiModel: string;
  geminiFallbackModel: string;
  useVertexai: boolean;
  waitTimeoutSec: number;
  maxFileMb: number;
  maxFileBytes: number;
}

function resolveVertexAi(raw: string | undefined): boolean {
  const normalized = (raw ?? "false").trim().toLowerCase();
  if (normalized === "auto" || normalized === "" || ["false", "0", "no", "off"].includes(normalized)) {
    return false;
  }
  if (["true", "1", "yes", "on"].includes(normalized)) {
    return true;
  }
  throw new Error(`Invalid GEMINI_VERTEXAI value: ${raw}`);
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number): number {
  if (!raw || !raw.trim()) {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    return fallback;
  }
  return parsed;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const telegramBotToken = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const telegramWebhookSecret = (env.TELEGRAM_WEBHOOK_SECRET ?? "").trim() || undefined;
  const botIdRaw = (env.BOT_ID ?? "").trim();
  const botId = botIdRaw ? Number.parseInt(botIdRaw, 10) : undefined;
  const botUsername = (env.BOT_USERNAME ?? "").trim().replace(/^@/, "") || undefined;

  const geminiApiKey = (env.GEMINI_API_KEY ?? "").trim();
  const geminiModel = (env.GEMINI_MODEL ?? "gemini-4-hydrogen").trim() || "gemini-4-hydrogen";
  const geminiFallbackModel = (env.GEMINI_FALLBACK_MODEL ?? "gemini-3.8-flash").trim() || "gemini-3.8-flash";
  const useVertexai = resolveVertexAi(env.GEMINI_VERTEXAI);
  const waitTimeoutSec = parsePositiveInt(env.WAIT_TIMEOUT_SEC, 300, 10);
  const maxFileMb = parsePositiveInt(env.MAX_FILE_MB, 18, 1);

  return {
    telegramBotToken,
    telegramWebhookSecret,
    botId: Number.isFinite(botId) ? botId : undefined,
    botUsername,
    geminiApiKey,
    geminiModel,
    geminiFallbackModel,
    useVertexai,
    waitTimeoutSec,
    maxFileMb,
    maxFileBytes: maxFileMb * 1024 * 1024,
  };
}
