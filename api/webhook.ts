// TypeScript | api/webhook.ts | ai-telegram-bot
import { waitUntil } from "@vercel/functions";
import { loadSettings } from "../lib/config.js";
import { parseAttachment } from "../lib/docParser.js";
import { GeminiError, solveWithGemini } from "../lib/gemini.js";
import { handleUpdate } from "../lib/handler.js";
import { TelegramClient, type TelegramUpdate } from "../lib/telegram.js";

const VERCEL_CTX_SYMBOL = Symbol.for("@vercel/request-context");

function hasWaitUntil(): boolean {
  const ctxHolder = (globalThis as Record<symbol, { get?: () => { waitUntil?: unknown } }>)[
    VERCEL_CTX_SYMBOL
  ];
  return typeof ctxHolder?.get?.()?.waitUntil === "function";
}

function isAuthorized(request: Request, secret: string | undefined): boolean {
  if (!secret) {
    return true;
  }
  return request.headers.get("x-telegram-bot-api-secret-token") === secret;
}

export async function GET(request: Request): Promise<Response> {
  const settings = loadSettings();
  const url = new URL(request.url);
  const probeMode = url.searchParams.get("probe");

  if (probeMode === "1") {
    if (!isAuthorized(request, settings.telegramWebhookSecret)) {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const prompt = "Reply briefly: what is 2 + 2?";
    try {
      const t0 = Date.now();
      const sampleAnswer = await solveWithGemini(settings, {
        inlineParts: [],
        textBlocks: [],
        userPrompt: prompt,
      });
      return Response.json({
        ok: true,
        provider: "gemini",
        model: settings.geminiModel,
        mode: settings.useVertexai ? "vertexai" : "aistudio",
        ms: Date.now() - t0,
        sampleAnswer,
      });
    } catch (err) {
      if (err instanceof GeminiError) {
        return Response.json(
          {
            ok: false,
            provider: "gemini",
            model: settings.geminiModel,
            error: err.userMessage,
            detail: err.detail,
          },
          { status: 502 },
        );
      }
      return Response.json(
        {
          ok: false,
          error: "Unexpected error",
          detail: err instanceof Error ? err.message : String(err),
        },
        { status: 502 },
      );
    }
  }

  return Response.json({
    ok: true,
    bot: settings.botUsername ?? "ai-telegram-bot",
    model: settings.geminiModel,
    fallbackModel: settings.geminiFallbackModel,
    mode: settings.useVertexai ? "vertexai" : "aistudio",
    formats: ["photo", "pdf", "docx", "doc", "pptx", "ppt"],
    hasWaitUntil: hasWaitUntil(),
  });
}

export async function POST(request: Request): Promise<Response> {
  const settings = loadSettings();

  if (!isAuthorized(request, settings.telegramWebhookSecret)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  if (url.searchParams.get("probe") === "file") {
    let payload: {
      fileName?: string;
      mimeType?: string;
      base64?: string;
      prompt?: string;
    };
    try {
      payload = (await request.json()) as typeof payload;
    } catch {
      return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
    }

    if (!payload.base64) {
      return Response.json({ ok: false, error: "Missing base64" }, { status: 400 });
    }

    const t0 = Date.now();
    try {
      const buf = Buffer.from(payload.base64, "base64");
      const parsed = await parseAttachment(buf, payload.fileName, payload.mimeType);
      const answer = await solveWithGemini(
        settings,
        {
          inlineParts: parsed.inlineParts,
          textBlocks: parsed.textBlocks,
          userPrompt: payload.prompt ?? "",
        },
        fetch,
        { deadlineAt: Date.now() + 52_000 },
      );
      return Response.json({
        ok: true,
        kind: parsed.kind,
        textChars: parsed.textBlocks.join("\n").length,
        inlineParts: parsed.inlineParts.length,
        provider: "gemini",
        ms: Date.now() - t0,
        answer,
      });
    } catch (err) {
      return Response.json(
        {
          ok: false,
          provider: "gemini",
          ms: Date.now() - t0,
          error: err instanceof GeminiError ? err.userMessage : String(err),
          detail: err instanceof GeminiError ? err.detail : String(err),
        },
        { status: 502 },
      );
    }
  }

  if (!settings.telegramBotToken || !settings.geminiApiKey) {
    return Response.json({ ok: false, error: "Server configuration incomplete" }, { status: 500 });
  }

  let update: TelegramUpdate | undefined;
  try {
    update = (await request.json()) as TelegramUpdate | undefined;
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  if (!update || typeof update.update_id !== "number") {
    return Response.json({ ok: false, error: "Invalid Telegram update" }, { status: 400 });
  }

  console.log("tg_update", {
    update_id: update.update_id,
    chat_type: update.message?.chat?.type ?? null,
    has_text: Boolean(update.message?.text),
    has_photo: Boolean(update.message?.photo?.length),
    has_doc: Boolean(update.message?.document),
    media_group_id: update.message?.media_group_id ?? null,
  });

  const tg = new TelegramClient(settings.telegramBotToken);
  const task = handleUpdate(update, tg, settings).catch((err) => {
    console.error("Webhook handleUpdate error:", err);
  });

  if (hasWaitUntil()) {
    waitUntil(task);
  } else {
    await task;
  }

  return Response.json({ ok: true });
}
