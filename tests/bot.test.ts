// TypeScript | tests/bot.test.ts | ai-telegram-bot
import CFB from "cfb";
import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSettings, type Settings } from "../lib/config.js";
import {
  detectFileKind,
  isSupportedAttachment,
  parseAttachment,
} from "../lib/docParser.js";
import {
  hasBotMention,
  markdownToSafeHtml,
  splitTelegramMessage,
  stripBotMention,
} from "../lib/formatting.js";
import {
  buildGeminiEndpoint,
  GeminiError,
  solveWithGemini,
} from "../lib/gemini.js";
import { handleUpdate, resetRuntimeStateForTests } from "../lib/handler.js";
import type { TelegramApi } from "../lib/telegram.js";

const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    telegramBotToken: "123456:TEST_TOKEN",
    botId: 123456,
    botUsername: "example_ai_bot",
    geminiApiKey: "TEST_GEMINI_KEY",
    geminiModel: "gemini-4-hydrogen",
    geminiFallbackModel: "gemini-3.8-flash",
    useVertexai: false,
    waitTimeoutSec: 300,
    maxFileMb: 18,
    maxFileBytes: 18 * 1024 * 1024,
    ...overrides,
  };
}

function makePptRecord(
  recVer: number,
  recInstance: number,
  recType: number,
  payload: Buffer,
): Buffer {
  const header = Buffer.alloc(8);
  const verAndInst = ((recInstance & 0x0fff) << 4) | (recVer & 0x0f);
  header.writeUInt16LE(verAndInst, 0);
  header.writeUInt16LE(recType, 2);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function createMockTg(files: Record<string, Buffer> = {}) {
  let nextMsgId = 100;
  const sent: Array<{
    chatId: number;
    text: string;
    replyToMessageId?: number;
    parseMode?: string;
    replyMarkup?: unknown;
  }> = [];
  const edited: Array<{
    messageId: number;
    text: string;
    parseMode?: string;
    replyMarkup?: unknown;
  }> = [];

  const api: TelegramApi = {
    async getMe() {
      return { id: 123456, username: "example_ai_bot" };
    },
    async getFile(fileId: string) {
      return { file_path: fileId, file_size: files[fileId]?.length ?? 10 };
    },
    async downloadFile(filePath: string) {
      return files[filePath] ?? Buffer.alloc(0);
    },
    async sendMessage(params) {
      const message_id = ++nextMsgId;
      sent.push(params);
      return {
        message_id,
        chat: { id: params.chatId, type: "supergroup" },
        from: { id: 123456, is_bot: true, username: "example_ai_bot" },
        text: params.text,
      };
    },
    async editMessageText(params) {
      edited.push(params);
    },
    async sendChatAction() {},
    async answerCallbackQuery() {},
  };

  return { api, sent, edited };
}

describe("config & formatting", () => {
  it("loads Gemini defaults and supports GEMINI_VERTEXAI=true", () => {
    const s1 = loadSettings({ TELEGRAM_BOT_TOKEN: "1:2", GEMINI_API_KEY: "TEST_KEY" });
    expect(s1.useVertexai).toBe(false);
    expect(s1.geminiModel).toBe("gemini-4-hydrogen");
    expect(s1.geminiFallbackModel).toBe("gemini-3.8-flash");

    const s2 = loadSettings({
      TELEGRAM_BOT_TOKEN: "1:2",
      GEMINI_API_KEY: "TEST_KEY",
      GEMINI_VERTEXAI: "true",
    });
    expect(s2.useVertexai).toBe(true);
  });

  it("handles mentions, safe HTML conversion, and chunking", () => {
    expect(
      hasBotMention(
        "@example_ai_bot solve this",
        [{ type: "mention", offset: 0, length: 15 }],
        "example_ai_bot",
        123456,
      ),
    ).toBe(true);
    expect(stripBotMention("@example_ai_bot solve this", "example_ai_bot")).toBe("solve this");

    const html = markdownToSafeHtml("# Title\n- **Bold** item\n`a < b`\n```js\nconst x = 1;\n```");
    expect(html).toContain("<b>Title</b>");
    expect(html).toContain("• <b>Bold</b> item");
    expect(html).toContain("<code>a &lt; b</code>");
    expect(html).toContain("<pre>const x = 1;</pre>");

    const chunks = splitTelegramMessage("word ".repeat(1000), 4000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 4000)).toBe(true);
  });
});

describe("docParser", () => {
  it("parses DOCX with text, table cell, and embedded image", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      "<w:document><w:body><w:p><w:r><w:t>Solve 2x + 6 = 14</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>TableValue</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>",
    );
    zip.file("word/media/img1.png", SAMPLE_PNG);
    const buf = await zip.generateAsync({ type: "nodebuffer" });

    const parsed = await parseAttachment(buf, "homework.docx");
    expect(parsed.kind).toBe("docx");
    expect(parsed.textBlocks.join("\n")).toContain("2x + 6 = 14");
    expect(parsed.textBlocks.join("\n")).toContain("TableValue");
    expect(parsed.inlineParts.length).toBeGreaterThanOrEqual(1);
  });

  it("detects ZIP-disguised DOCX with .doc extension", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      "<w:document><w:body><w:p><w:r><w:t>Hello DOC</w:t></w:r></w:p></w:body></w:document>",
    );
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    expect(detectFileKind("report.doc", undefined, buf)).toBe("docx");
  });

  it("parses PPTX slides in numeric order with speaker notes and image", async () => {
    const zip = new JSZip();
    zip.file("ppt/slides/slide10.xml", "<a:t>Slide ten</a:t>");
    zip.file("ppt/slides/slide2.xml", "<a:t>Slide two</a:t>");
    zip.file("ppt/notesSlides/notesSlide2.xml", "<a:t>Speaker note two</a:t>");
    zip.file("ppt/media/pic.png", SAMPLE_PNG);
    const buf = await zip.generateAsync({ type: "nodebuffer" });

    const parsed = await parseAttachment(buf, "deck.pptx");
    expect(parsed.kind).toBe("pptx");
    const joined = parsed.textBlocks.join("\n");
    expect(joined.indexOf("Slide two")).toBeLessThan(joined.indexOf("Slide ten"));
    expect(joined).toContain("Speaker note two");
    expect(parsed.inlineParts).toHaveLength(1);
  });

  it("parses legacy binary PPT (OLE2 CFB) with UTF-16LE text atom", async () => {
    const textPayload = Buffer.from("Legacy PPT text", "utf16le");
    const slideContainer = makePptRecord(0x0f, 0, 1006, makePptRecord(0, 0, 4000, textPayload));
    const cfb = CFB.utils.cfb_new();
    CFB.utils.cfb_add(cfb, "PowerPoint Document", slideContainer);
    const buf = Buffer.from(CFB.write(cfb, { type: "buffer" }));

    const parsed = await parseAttachment(buf, "legacy.ppt");
    expect(parsed.kind).toBe("ppt");
    expect(parsed.textBlocks.join("\n")).toContain("Legacy PPT text");
  });

  it("handles PDF inline part and rejects unsupported .zip", async () => {
    const pdfBuf = Buffer.from("%PDF-1.4\n...");
    const parsed = await parseAttachment(pdfBuf, "file.pdf", "application/pdf");
    expect(parsed.kind).toBe("pdf");
    expect(parsed.inlineParts[0].mimeType).toBe("application/pdf");
    expect(isSupportedAttachment("archive.zip", "application/zip")).toBe(false);
    expect(isSupportedAttachment("notes.doc", "application/msword")).toBe(true);
    expect(isSupportedAttachment("slides.ppt", "application/vnd.ms-powerpoint")).toBe(true);
  });
});

describe("gemini client", () => {
  it("builds AI Studio and Vertex AI endpoints", () => {
    expect(buildGeminiEndpoint(makeSettings({ useVertexai: false }))).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent",
    );
    expect(buildGeminiEndpoint(makeSettings({ useVertexai: true }))).toBe(
      "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-4-hydrogen:generateContent",
    );
  });

  it("sends thinkingLevel LOW and falls back from gemini-4-hydrogen to gemini-3.8-flash on 503", async () => {
    const settings = makeSettings();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (url, init) => {
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      if (calls.length === 1) {
        return new Response("high demand", { status: 503 });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "4" }] } }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const answer = await solveWithGemini(
      settings,
      { inlineParts: [], textBlocks: [], userPrompt: "2 + 2?" },
      mockFetch,
    );
    expect(answer).toBe("4");
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain("gemini-4-hydrogen");
    expect((calls[0].body.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({
      thinkingLevel: "LOW",
    });
    expect(calls[1].url).toContain("gemini-3.8-flash");
  });

  it("translates 401, 403, 404, 429, and 503 into clear GeminiError messages", async () => {
    const settings = makeSettings({ geminiFallbackModel: "gemini-4-hydrogen" });
    for (const [status, body, expected] of [
      [401, "API_KEY_INVALID", "401"],
      [403, "PERMISSION_DENIED", "403"],
      [404, "not found", "404"],
      [429, "RESOURCE_EXHAUSTED", "429"],
      [503, "UNAVAILABLE", "503"],
    ] as const) {
      const mockFetch = vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
      try {
        await solveWithGemini(
          settings,
          { inlineParts: [], textBlocks: [], userPrompt: "hi" },
          mockFetch,
        );
        throw new Error(`Expected GeminiError for ${status}`);
      } catch (err) {
        expect(err).toBeInstanceOf(GeminiError);
        expect((err as GeminiError).userMessage).toContain(expected);
      }
    }
  });
});

describe("telegram handler", () => {
  beforeEach(() => {
    resetRuntimeStateForTests();
  });

  it("handles /start, /help, /solve, /ask, /cancel, mention text, and reply follow-up", async () => {
    const { api, sent, edited } = createMockTg();
    const solveFn = vi.fn(async (_s, input) => `Answer: ${input.userPrompt}`);

    await handleUpdate(
      {
        update_id: 1,
        message: {
          message_id: 10,
          chat: { id: 10, type: "private" },
          from: { id: 1, username: "alice" },
          text: "/start",
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(sent.at(-1)?.text).toContain("AI Telegram Bot");
    expect(solveFn).not.toHaveBeenCalled();

    await handleUpdate(
      {
        update_id: 2,
        message: {
          message_id: 11,
          chat: { id: -100, type: "supergroup" },
          from: { id: 1, username: "alice" },
          text: "/solve x + 2 = 5",
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(edited.at(-1)?.text).toBe("Answer: x + 2 = 5");

    await handleUpdate(
      {
        update_id: 3,
        message: {
          message_id: 12,
          chat: { id: -100, type: "supergroup" },
          from: { id: 1, username: "alice" },
          text: "/ask hello",
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(edited.at(-1)?.text).toBe("Answer: hello");

    await handleUpdate(
      {
        update_id: 4,
        message: {
          message_id: 13,
          chat: { id: -100, type: "supergroup" },
          from: { id: 1, username: "alice" },
          text: "@example_ai_bot explain this",
          entities: [{ type: "mention", offset: 0, length: 15 }],
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(edited.at(-1)?.text).toBe("Answer: explain this");

    await handleUpdate(
      {
        update_id: 5,
        message: {
          message_id: 14,
          chat: { id: -100, type: "supergroup" },
          from: { id: 1, username: "alice" },
          text: "why?",
          reply_to_message: {
            message_id: 101,
            chat: { id: -100, type: "supergroup" },
            from: { id: 123456, is_bot: true, username: "example_ai_bot" },
            text: "Previous explanation",
          },
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(solveFn).toHaveBeenCalledTimes(4);
    expect(edited.at(-1)?.text).toBe("Answer: why?");

    await handleUpdate(
      {
        update_id: 6,
        message: {
          message_id: 15,
          chat: { id: -100, type: "supergroup" },
          from: { id: 1, username: "alice" },
          text: "/cancel",
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(sent.at(-1)?.text).toContain("All clear");
  });

  it("batches multi-file album (photo + DOCX) into a single Gemini call and rejects unsupported files", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      "<w:document><w:body><w:p><w:r><w:t>Find 3! = ?</w:t></w:r></w:p></w:body></w:document>",
    );
    const docxBuf = await zip.generateAsync({ type: "nodebuffer" });

    const { api, sent, edited } = createMockTg({
      "photo-1": SAMPLE_PNG,
      "docx-1": docxBuf,
      "zip-1": Buffer.from("zip"),
    });
    const solveFn = vi.fn(async (_s, input) => {
      expect(input.inlineParts).toHaveLength(1);
      expect(input.textBlocks[0]).toContain("Find 3! = ?");
      expect(input.userPrompt).toBe("solve both");
      return "**Answer:** 6";
    });

    await Promise.all([
      handleUpdate(
        {
          update_id: 20,
          message: {
            message_id: 200,
            chat: { id: -200, type: "supergroup" },
            from: { id: 2, username: "bob" },
            media_group_id: "alb-1",
            caption: "@example_ai_bot solve both",
            caption_entities: [{ type: "mention", offset: 0, length: 15 }],
            photo: [{ file_id: "photo-1", width: 100, height: 100, file_size: SAMPLE_PNG.length }],
          },
        },
        api,
        makeSettings(),
        solveFn,
        { albumDelayMs: 25 },
      ),
      handleUpdate(
        {
          update_id: 21,
          message: {
            message_id: 201,
            chat: { id: -200, type: "supergroup" },
            from: { id: 2, username: "bob" },
            media_group_id: "alb-1",
            document: {
              file_id: "docx-1",
              file_name: "hw.docx",
              mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              file_size: docxBuf.length,
            },
          },
        },
        api,
        makeSettings(),
        solveFn,
        { albumDelayMs: 25 },
      ),
    ]);

    expect(solveFn).toHaveBeenCalledTimes(1);
    expect(edited.at(-1)?.text).toContain("<b>Answer:</b> 6");

    await handleUpdate(
      {
        update_id: 22,
        message: {
          message_id: 202,
          chat: { id: -200, type: "supergroup" },
          from: { id: 2, username: "bob" },
          caption: "@example_ai_bot",
          caption_entities: [{ type: "mention", offset: 0, length: 15 }],
          document: {
            file_id: "zip-1",
            file_name: "bad.zip",
            mime_type: "application/zip",
            file_size: 3,
          },
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(sent.at(-1)?.text).toContain("Unsupported file format");
  });

  it("handles Reply-to-photo mention in group chats", async () => {
    const { api, edited } = createMockTg({ "photo-r": SAMPLE_PNG });
    const solveFn = vi.fn(async (_s, input) => {
      expect(input.inlineParts).toHaveLength(1);
      expect(input.userPrompt).toBe("solve this");
      return "Done!";
    });

    await handleUpdate(
      {
        update_id: 30,
        message: {
          message_id: 301,
          chat: { id: -300, type: "group" },
          from: { id: 3, username: "carol" },
          text: "@example_ai_bot solve this",
          entities: [{ type: "mention", offset: 0, length: 15 }],
          reply_to_message: {
            message_id: 300,
            chat: { id: -300, type: "group" },
            from: { id: 4, username: "dave" },
            photo: [{ file_id: "photo-r", width: 100, height: 100, file_size: SAMPLE_PNG.length }],
          },
        },
      },
      api,
      makeSettings(),
      solveFn,
    );
    expect(solveFn).toHaveBeenCalledTimes(1);
    expect(edited.at(-1)?.text).toBe("Done!");
  });
});
