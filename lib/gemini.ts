// TypeScript | lib/gemini.ts | ai-telegram-bot
import type { Settings } from "./config.js";
import type { InlinePart } from "./docParser.js";

export const SYSTEM_PROMPT = `You are a helpful, friendly, and accurate multimodal AI assistant inside a Telegram chat.

Language & tone:
- Always reply in the same language as the user's message (English, Russian, etc.).
- Keep answers warm, clear, natural, and concise — no robotic boilerplate.
- For casual greetings or small talk, reply briefly in 1–3 natural sentences.
- For simple questions, give the direct answer first followed by a brief clear explanation.
- For complex problems, documents, or presentations, structure the reply clearly: **Answer** / **Step-by-step explanation**.

Working with attachments:
- You can inspect attached photos, screenshots, PDF documents, Word files (DOC/DOCX), and PowerPoint slides (PPT/PPTX).
- When multiple attachments are provided together, analyze them as one combined request.
- If a photo or document is blurry or missing information, politely note what is unclear and still solve everything that is readable.

CRITICAL TELEGRAM FORMATTING RULES:
- NEVER output raw LaTeX ($...$, $$...$$, \\frac, \\sqrt, \\cdot, \\begin, \\left, \\right, \\alpha, etc.) — Telegram does not render LaTeX.
- Write math and chemistry in clean Unicode text:
  - superscripts & subscripts: x², x³, xⁿ, H₂O, a₁, x₀
  - symbols: √(x + 1), ±, ×, ÷, ≤, ≥, ≠, ≈, →, ⇒, ⇔, ∞, °, π, α, β, γ, Δ, θ, λ, Σ, ∫
  - fractions: (a + b) / (c - d) or a/b
  - code blocks: \`\`\`lang ... \`\`\`
- Use **bold** for emphasis. Avoid Markdown # headings or |---| tables.`;

const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

export class GeminiError extends Error {
  readonly userMessage: string;
  readonly detail: string;

  constructor(userMessage: string, detail = "") {
    super(detail || userMessage);
    this.userMessage = userMessage;
    this.detail = detail || userMessage;
  }
}

export function buildGeminiEndpoint(settings: Settings, modelOverride?: string): string {
  const model = encodeURIComponent(modelOverride ?? settings.geminiModel);
  if (settings.useVertexai) {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`;
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

function supportsThinkingLevel(model: string): boolean {
  const lower = model.toLowerCase();
  return !lower.includes("lite") && (lower.startsWith("gemini-3") || lower.startsWith("gemini-4"));
}

export function translateGeminiHttpError(status: number, bodyText: string): GeminiError {
  const lower = bodyText.toLowerCase();

  if (
    status === 403 &&
    (lower.includes("has not been used in project") ||
      lower.includes("disabled") ||
      lower.includes("permission_denied"))
  ) {
    return new GeminiError(
      "Access to the Vertex AI API is not enabled for this Google Cloud project (403). Enable aiplatform.googleapis.com or use an AI Studio API key.",
      `HTTP ${status}: ${bodyText}`,
    );
  }

  if (status === 400 && lower.includes("location")) {
    return new GeminiError(
      "Your current region is not supported by this Gemini API endpoint (400).",
      `HTTP ${status}: ${bodyText}`,
    );
  }

  if (status === 404) {
    return new GeminiError(
      "Configured Gemini model was not found (404). Please check GEMINI_MODEL.",
      `HTTP ${status}: ${bodyText}`,
    );
  }

  if (status === 429 || lower.includes("resource_exhausted") || lower.includes("quota")) {
    return new GeminiError(
      "Rate limit reached (429). Please wait a moment and try again.",
      `HTTP ${status}: ${bodyText}`,
    );
  }

  if (status === 401 || lower.includes("api_key_invalid") || lower.includes("api key not valid")) {
    return new GeminiError(
      "Invalid GEMINI_API_KEY (401). Please check your bot configuration.",
      `HTTP ${status}: ${bodyText}`,
    );
  }

  if (status === 503 || lower.includes("unavailable") || lower.includes("high demand")) {
    return new GeminiError(
      "Gemini is temporarily overloaded (503). Please try again in a few seconds.",
      `HTTP ${status}: ${bodyText}`,
    );
  }

  return new GeminiError(
    "Something went wrong while contacting Gemini. Please try again shortly.",
    `HTTP ${status}: ${bodyText}`,
  );
}

export interface SolveInput {
  inlineParts: InlinePart[];
  textBlocks: string[];
  userPrompt: string;
}

export interface SolveOptions {
  deadlineAt?: number;
}

interface AttemptResult {
  ok: true;
  text: string;
}

interface AttemptFailure {
  ok: false;
  retryable: boolean;
  error: GeminiError;
}

async function callGeminiModel(
  settings: Settings,
  model: string,
  parts: Array<Record<string, unknown>>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<AttemptResult | AttemptFailure> {
  const endpoint = buildGeminiEndpoint(settings, model);
  const generationConfig: Record<string, unknown> = {
    temperature: 0.65,
  };
  if (supportsThinkingLevel(model)) {
    generationConfig.thinkingConfig = { thinkingLevel: "LOW" };
  }

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": settings.geminiApiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_PROMPT }],
        },
        contents: [
          {
            role: "user",
            parts,
          },
        ],
        generationConfig,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      retryable: true,
      error: new GeminiError(
        "Request to Gemini timed out. Please try again.",
        message,
      ),
    };
  }

  const rawBody = await response.text();
  if (!response.ok) {
    return {
      ok: false,
      retryable: RETRYABLE_HTTP_STATUSES.has(response.status),
      error: translateGeminiHttpError(response.status, rawBody),
    };
  }

  let parsed: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return {
      ok: false,
      retryable: false,
      error: new GeminiError(
        "Gemini returned an unreadable response. Please try again.",
        rawBody.slice(0, 300),
      ),
    };
  }

  const answer = (parsed.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();

  if (!answer) {
    return {
      ok: false,
      retryable: false,
      error: new GeminiError(
        "The model returned an empty answer. Try rephrasing your question or sending a clearer photo.",
        "Empty Gemini candidate text",
      ),
    };
  }

  return { ok: true, text: answer };
}

export async function solveWithGemini(
  settings: Settings,
  input: SolveInput,
  fetchImpl: typeof fetch = fetch,
  opts: SolveOptions = {},
): Promise<string> {
  const parts: Array<Record<string, unknown>> = [];

  for (const part of input.inlineParts) {
    parts.push({
      inlineData: {
        mimeType: part.mimeType,
        data: part.data.toString("base64"),
      },
    });
  }

  const textSections: string[] = [];
  if (input.textBlocks.length > 0) {
    textSections.push(input.textBlocks.join("\n\n"));
  }
  const cleanPrompt = input.userPrompt.trim();
  if (cleanPrompt) {
    textSections.push(`User message: ${cleanPrompt}`);
  } else if (input.inlineParts.length > 0 || input.textBlocks.length > 0) {
    textSections.push("Analyze and answer based on the attached files.");
  }

  if (parts.length === 0 && textSections.length === 0) {
    throw new GeminiError("Send a question, photo, or file (PDF, DOCX, DOC, PPTX, PPT).");
  }

  if (textSections.length > 0) {
    parts.push({ text: textSections.join("\n\n") });
  }

  const computeTimeout = (): number => {
    if (opts.deadlineAt === undefined) {
      return 28_000;
    }
    return Math.min(30_000, Math.max(1_000, opts.deadlineAt - Date.now() - 2_000));
  };

  if (opts.deadlineAt !== undefined && opts.deadlineAt - Date.now() < 5_000) {
    throw new GeminiError(
      "Request to Gemini timed out. Please try again.",
      "Deadline budget exhausted before Gemini call",
    );
  }

  const t0 = Date.now();
  const first = await callGeminiModel(settings, settings.geminiModel, parts, fetchImpl, computeTimeout());
  if (first.ok) {
    console.log("gemini_ok", { model: settings.geminiModel, ms: Date.now() - t0 });
    return first.text;
  }

  const fallback = settings.geminiFallbackModel;
  const hasTimeForFallback = opts.deadlineAt === undefined || opts.deadlineAt - Date.now() >= 8_000;
  if (first.retryable && fallback && fallback !== settings.geminiModel && hasTimeForFallback) {
    console.warn("gemini_fallback", {
      from: settings.geminiModel,
      to: fallback,
      reason: first.error.detail.slice(0, 200),
    });
    const t1 = Date.now();
    const second = await callGeminiModel(settings, fallback, parts, fetchImpl, computeTimeout());
    if (second.ok) {
      console.log("gemini_ok", { model: fallback, ms: Date.now() - t1, fallback: true });
      return second.text;
    }
    throw second.error;
  }

  throw first.error;
}
