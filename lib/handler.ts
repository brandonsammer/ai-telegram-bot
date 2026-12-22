// TypeScript | lib/handler.ts | ai-telegram-bot
import type { Settings } from "./config.js";
import {
  isSupportedAttachment,
  parseAttachment,
  type InlinePart,
} from "./docParser.js";
import { hasBotMention, stripBotMention } from "./formatting.js";
import {
  GeminiError,
  solveWithGemini,
  type SolveInput,
  type SolveOptions,
} from "./gemini.js";
import { MediaGroupBuffer } from "./mediaGroupBuffer.js";
import {
  sendSolutionReply,
  type TelegramApi,
  type TelegramMessage,
  type TelegramUpdate,
} from "./telegram.js";

const SUPPORTED_LIST = "photos, PDF, DOCX, DOC, PPTX, PPT";
const MAX_ALBUM_ITEMS = 10;
const MAX_INLINE_BYTES = 14 * 1024 * 1024;

const processedUpdates = new Set<number>();
const mediaGroupBuffer = new MediaGroupBuffer();

let cachedBotIdentity: { id: number; username: string } | null = null;

export function resetRuntimeStateForTests(): void {
  processedUpdates.clear();
  mediaGroupBuffer.clear();
  cachedBotIdentity = null;
}

interface ExtractedAttachmentMeta {
  fileId: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
}

function getAttachmentMeta(msg: TelegramMessage): ExtractedAttachmentMeta | null {
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    return {
      fileId: largest.file_id,
      fileName: "photo.jpg",
      mimeType: "image/jpeg",
      fileSize: largest.file_size,
    };
  }
  if (msg.document) {
    return {
      fileId: msg.document.file_id,
      fileName: msg.document.file_name,
      mimeType: msg.document.mime_type,
      fileSize: msg.document.file_size,
    };
  }
  return null;
}

async function resolveBotIdentity(
  tg: TelegramApi,
  settings: Settings,
): Promise<{ id: number; username: string }> {
  if (settings.botId && settings.botUsername) {
    return { id: settings.botId, username: settings.botUsername };
  }
  if (cachedBotIdentity) {
    return cachedBotIdentity;
  }
  cachedBotIdentity = await tg.getMe();
  return cachedBotIdentity;
}

export type SolveFn = (
  settings: Settings,
  input: SolveInput,
  fetchImpl?: typeof fetch,
  opts?: SolveOptions,
) => Promise<string>;

export interface HandleUpdateOptions {
  albumDelayMs?: number;
}

function startTypingKeepAlive(tg: TelegramApi, chatId: number): () => void {
  void tg.sendChatAction(chatId, "typing").catch(() => {});
  const timer = setInterval(() => {
    void tg.sendChatAction(chatId, "typing").catch(() => {});
  }, 4500);
  return () => clearInterval(timer);
}

async function deliverError(
  tg: TelegramApi,
  chatId: number,
  statusMsgId: number,
  replyToMsgId: number,
  text: string,
): Promise<void> {
  try {
    await tg.editMessageText({
      chatId,
      messageId: statusMsgId,
      text,
    });
  } catch (editErr) {
    console.warn("editMessageText failed on error, falling back to sendMessage:", editErr);
    await tg.sendMessage({
      chatId,
      text,
      replyToMessageId: replyToMsgId,
    });
  }
}

async function processAttachmentsAndSolve(
  tg: TelegramApi,
  settings: Settings,
  anchorMessage: TelegramMessage,
  attachmentMessages: TelegramMessage[],
  userPrompt: string,
  solveFn: SolveFn,
): Promise<void> {
  const candidates = attachmentMessages.slice(0, MAX_ALBUM_ITEMS);
  const supportedItems: Array<{ msg: TelegramMessage; meta: ExtractedAttachmentMeta }> = [];
  const skippedUnsupported: string[] = [];

  for (const msg of candidates) {
    const meta = getAttachmentMeta(msg);
    if (!meta) {
      continue;
    }
    if (!isSupportedAttachment(meta.fileName, meta.mimeType)) {
      skippedUnsupported.push(meta.fileName ?? meta.mimeType ?? "unknown file");
      continue;
    }
    supportedItems.push({ msg, meta });
  }

  if (supportedItems.length === 0) {
    await tg.sendMessage({
      chatId: anchorMessage.chat.id,
      replyToMessageId: anchorMessage.message_id,
      text: `Unsupported file format. Supported formats: ${SUPPORTED_LIST}.`,
    });
    return;
  }

  for (const { meta } of supportedItems) {
    if (meta.fileSize && meta.fileSize > settings.maxFileBytes) {
      await tg.sendMessage({
        chatId: anchorMessage.chat.id,
        replyToMessageId: anchorMessage.message_id,
        text: `File "${meta.fileName ?? "attachment"}" exceeds the ${settings.maxFileMb} MB limit. Please send a smaller file or a screenshot.`,
      });
      return;
    }
  }

  const statusMsg = await tg.sendMessage({
    chatId: anchorMessage.chat.id,
    text: "🤖 Analyzing your attachment(s)...",
    replyToMessageId: anchorMessage.message_id,
  });

  console.log("solve_start", {
    kind: "attachments",
    count: supportedItems.length,
    chat_id: anchorMessage.chat.id,
  });

  const stopTyping = startTypingKeepAlive(tg, anchorMessage.chat.id);

  try {
    const allInlineParts: InlinePart[] = [];
    const allTextBlocks: string[] = [];
    let totalInlineBytes = 0;

    for (const { meta } of supportedItems) {
      const fileInfo = await tg.getFile(meta.fileId);
      if (fileInfo.file_size && fileInfo.file_size > settings.maxFileBytes) {
        await deliverError(
          tg,
          anchorMessage.chat.id,
          statusMsg.message_id,
          anchorMessage.message_id,
          `File "${meta.fileName ?? "attachment"}" exceeds the ${settings.maxFileMb} MB limit.`,
        );
        return;
      }

      const buffer = await tg.downloadFile(fileInfo.file_path);
      if (buffer.length > settings.maxFileBytes) {
        await deliverError(
          tg,
          anchorMessage.chat.id,
          statusMsg.message_id,
          anchorMessage.message_id,
          `File "${meta.fileName ?? "attachment"}" exceeds the ${settings.maxFileMb} MB limit.`,
        );
        return;
      }

      const parsed = await parseAttachment(buffer, meta.fileName, meta.mimeType);
      for (const part of parsed.inlineParts) {
        if (totalInlineBytes + part.data.length > MAX_INLINE_BYTES) {
          allTextBlocks.push(
            `Note: attachment "${meta.fileName ?? "file"}" was omitted because total payload exceeded the 14 MB inline limit.`,
          );
          break;
        }
        totalInlineBytes += part.data.length;
        allInlineParts.push(part);
      }
      allTextBlocks.push(...parsed.textBlocks);
    }

    if (allInlineParts.length === 0 && allTextBlocks.length === 0) {
      await tg.editMessageText({
        chatId: anchorMessage.chat.id,
        messageId: statusMsg.message_id,
        text: "Could not extract text or images from this file. Try resaving it as PDF or sending a screenshot.",
      });
      return;
    }

    if (skippedUnsupported.length > 0) {
      allTextBlocks.push(
        `Note: user also attached unsupported files (${skippedUnsupported.join(", ")}), which were skipped.`,
      );
    }

    const answer = await solveFn(
      settings,
      {
        inlineParts: allInlineParts,
        textBlocks: allTextBlocks,
        userPrompt,
      },
      fetch,
      { deadlineAt: Date.now() + 52_000 },
    );
    await sendSolutionReply(
      tg,
      anchorMessage.chat.id,
      statusMsg.message_id,
      anchorMessage.message_id,
      answer,
    );
    console.log("solve_done", {
      kind: "attachments",
      chat_id: anchorMessage.chat.id,
      answer_len: answer.length,
    });
  } catch (err) {
    console.error("solve_error", {
      kind: "attachments",
      chat_id: anchorMessage.chat.id,
      detail: err instanceof GeminiError ? err.detail : String(err),
    });
    const text =
      err instanceof GeminiError
        ? err.userMessage
        : "Failed to process the file or contact Gemini. Please try again.";
    await deliverError(
      tg,
      anchorMessage.chat.id,
      statusMsg.message_id,
      anchorMessage.message_id,
      text,
    );
  } finally {
    stopTyping();
  }
}

async function processTextOnlySolve(
  tg: TelegramApi,
  settings: Settings,
  anchorMessage: TelegramMessage,
  userPrompt: string,
  solveFn: SolveFn,
  repliedContext?: string,
): Promise<void> {
  const statusMsg = await tg.sendMessage({
    chatId: anchorMessage.chat.id,
    text: "🤖 Thinking...",
    replyToMessageId: anchorMessage.message_id,
  });

  console.log("solve_start", {
    kind: "text",
    chat_id: anchorMessage.chat.id,
    prompt_len: userPrompt.length,
  });

  const textBlocks =
    repliedContext && repliedContext.trim()
      ? [`Context (replied message):\n${repliedContext.trim()}`]
      : [];

  const stopTyping = startTypingKeepAlive(tg, anchorMessage.chat.id);

  try {
    const answer = await solveFn(
      settings,
      {
        inlineParts: [],
        textBlocks,
        userPrompt,
      },
      fetch,
      { deadlineAt: Date.now() + 52_000 },
    );
    await sendSolutionReply(
      tg,
      anchorMessage.chat.id,
      statusMsg.message_id,
      anchorMessage.message_id,
      answer,
    );
    console.log("solve_done", {
      kind: "text",
      chat_id: anchorMessage.chat.id,
      answer_len: answer.length,
    });
  } catch (err) {
    console.error("solve_error", {
      kind: "text",
      chat_id: anchorMessage.chat.id,
      detail: err instanceof GeminiError ? err.detail : String(err),
    });
    const text =
      err instanceof GeminiError
        ? err.userMessage
        : "Something went wrong. Please try asking again in a moment.";
    await deliverError(
      tg,
      anchorMessage.chat.id,
      statusMsg.message_id,
      anchorMessage.message_id,
      text,
    );
  } finally {
    stopTyping();
  }
}

export async function handleUpdate(
  update: TelegramUpdate,
  tg: TelegramApi,
  settings: Settings,
  solveFn: SolveFn = solveWithGemini,
  options: HandleUpdateOptions = {},
): Promise<void> {
  if (processedUpdates.has(update.update_id)) {
    return;
  }
  processedUpdates.add(update.update_id);
  if (processedUpdates.size > 500) {
    const oldest = processedUpdates.values().next().value;
    if (oldest !== undefined) {
      processedUpdates.delete(oldest);
    }
  }

  const msg = update.message;
  if (!msg || !msg.from || msg.from.is_bot) {
    return;
  }

  const botInfo = await resolveBotIdentity(tg, settings);
  const botUsername = botInfo.username;
  const botId = botInfo.id;
  const isPrivate = msg.chat.type === "private";

  const rawText = (msg.text ?? "").trim();
  if (rawText.startsWith("/")) {
    const [rawCmd, ...rest] = rawText.split(/\s+/);
    const cmd = rawCmd.split("@")[0].toLowerCase();

    if (cmd === "/start" || cmd === "/help") {
      const mention = `@${botUsername}`;
      await tg.sendMessage({
        chatId: msg.chat.id,
        parseMode: "HTML",
        replyToMessageId: msg.message_id,
        text:
          `🤖 <b>AI Telegram Bot</b> (${mention})\n` +
          `Powered by Google Gemini. Send questions, screenshots, photos, or documents — I reply in your language.\n\n` +
          `<b>Supported attachments:</b> ${SUPPORTED_LIST}.\n\n` +
          `<b>Usage in groups:</b>\n` +
          `• Attach a photo or album with caption <code>${mention} solve this</code>\n` +
          `• Mention in text: <code>${mention} explain quantum tunneling</code>\n` +
          `• Reply to someone else's photo/file with <code>${mention} analyze</code>\n` +
          `• Reply directly to any of my messages for follow-ups\n\n` +
          `<b>Commands:</b>\n` +
          `• <code>/solve &lt;question&gt;</code> (alias: <code>/ask</code>)\n` +
          `• <code>/help</code> — show this message\n\n` +
          `In private chats you don't need to mention <code>${mention}</code> — just send text or files directly.`,
      });
      return;
    }

    if (cmd === "/cancel") {
      await tg.sendMessage({
        chatId: msg.chat.id,
        replyToMessageId: msg.message_id,
        text: "All clear — no pending operations. Send a message or file anytime.",
      });
      return;
    }

    if (cmd === "/solve" || cmd === "/ask") {
      const query = rest.join(" ").trim();
      if (!query) {
        await tg.sendMessage({
          chatId: msg.chat.id,
          replyToMessageId: msg.message_id,
          text: `Add a question after the command, for example: ${cmd} x² - 5x + 6 = 0`,
        });
        return;
      }
      await processTextOnlySolve(tg, settings, msg, query, solveFn);
      return;
    }
    return;
  }

  // 1. Incoming photo or document (single or album)
  const attachment = getAttachmentMeta(msg);
  if (attachment) {
    if (msg.media_group_id) {
      await mediaGroupBuffer.add(
        msg.chat.id,
        msg.media_group_id,
        msg,
        async (albumMessages) => {
          const anchor = albumMessages[0];
          const albumIsPrivate = anchor.chat.type === "private";
          const cleanedCaptions: string[] = [];

          for (const m of albumMessages) {
            const cleaned = stripBotMention(m.caption, botUsername);
            if (cleaned && !cleanedCaptions.includes(cleaned)) {
              cleanedCaptions.push(cleaned);
            }
          }

          const albumMentioned = albumMessages.some((m) =>
            hasBotMention(m.caption, m.caption_entities, botUsername, botId),
          );
          const replyToBot = albumMessages.find(
            (m) => m.reply_to_message?.from?.id === botId,
          )?.reply_to_message;

          if (!albumMentioned && !albumIsPrivate && !replyToBot) {
            return;
          }

          await processAttachmentsAndSolve(
            tg,
            settings,
            anchor,
            albumMessages,
            cleanedCaptions.join("\n").trim(),
            solveFn,
          );
        },
        options.albumDelayMs ?? 1200,
      );
      return;
    }

    const cleanedCaption = stripBotMention(msg.caption, botUsername);
    const captionMentioned = hasBotMention(
      msg.caption,
      msg.caption_entities,
      botUsername,
      botId,
    );
    const isReplyToBot = msg.reply_to_message?.from?.id === botId;

    if (!captionMentioned && !isPrivate && !isReplyToBot) {
      return;
    }

    const replyTextContext = isReplyToBot ? msg.reply_to_message?.text : undefined;
    const promptParts = [
      replyTextContext ? `Context (previous answer): ${replyTextContext}` : "",
      cleanedCaption,
    ].filter(Boolean);

    await processAttachmentsAndSolve(
      tg,
      settings,
      msg,
      [msg],
      promptParts.join("\n").trim(),
      solveFn,
    );
    return;
  }

  // 2. Text message
  if (!rawText) {
    return;
  }

  const textMentioned = hasBotMention(rawText, msg.entities, botUsername, botId);
  const isReplyToBot = msg.reply_to_message?.from?.id === botId;

  if (!textMentioned && !isPrivate && !isReplyToBot) {
    return;
  }

  const cleanPrompt = textMentioned ? stripBotMention(rawText, botUsername) : rawText;

  // Reply to a photo/file message while mentioning the bot
  if (msg.reply_to_message && getAttachmentMeta(msg.reply_to_message)) {
    const replied = msg.reply_to_message;
    const repliedCaption = stripBotMention(replied.caption, botUsername);
    const combined = [cleanPrompt, repliedCaption].filter(Boolean).join("\n").trim();
    await processAttachmentsAndSolve(tg, settings, msg, [replied], combined, solveFn);
    return;
  }

  // Empty mention (@bot with no text and no reply)
  if (!cleanPrompt && !msg.reply_to_message?.text) {
    await tg.sendMessage({
      chatId: msg.chat.id,
      replyToMessageId: msg.message_id,
      text: `I'm here! Send your question together with a photo or file (${SUPPORTED_LIST}) in one message.`,
    });
    return;
  }

  const repliedText = msg.reply_to_message?.text ?? msg.reply_to_message?.caption;
  await processTextOnlySolve(
    tg,
    settings,
    msg,
    cleanPrompt || "Explain this message.",
    solveFn,
    repliedText,
  );
}
