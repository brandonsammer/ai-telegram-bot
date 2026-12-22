// TypeScript | lib/telegram.ts | ai-telegram-bot
import { markdownToSafeHtml, splitTelegramMessage } from "./formatting.js";

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
  width: number;
  height: number;
}

export interface TelegramDocument {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramEntity {
  type: string;
  offset: number;
  length: number;
  user?: TelegramUser;
}

export interface TelegramMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: TelegramUser;
  text?: string;
  entities?: TelegramEntity[];
  caption?: string;
  caption_entities?: TelegramEntity[];
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  reply_to_message?: TelegramMessage;
  media_group_id?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramApi {
  getMe(): Promise<{ id: number; username: string }>;
  getFile(fileId: string): Promise<{ file_path: string; file_size?: number }>;
  downloadFile(filePath: string): Promise<Buffer>;
  sendMessage(params: {
    chatId: number;
    text: string;
    replyToMessageId?: number;
    parseMode?: "HTML";
    replyMarkup?: Record<string, unknown>;
  }): Promise<TelegramMessage>;
  editMessageText(params: {
    chatId: number;
    messageId: number;
    text: string;
    parseMode?: "HTML";
    replyMarkup?: Record<string, unknown>;
  }): Promise<void>;
  sendChatAction(chatId: number, action: "typing"): Promise<void>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
}

export class TelegramClient implements TelegramApi {
  private readonly baseUrl: string;
  private readonly fileBaseUrl: string;

  constructor(
    token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = `https://api.telegram.org/bot${token}`;
    this.fileBaseUrl = `https://api.telegram.org/file/bot${token}`;
  }

  private async call<T>(method: string, payload?: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}/${method}`, {
      method: payload ? "POST" : "GET",
      headers: payload ? { "Content-Type": "application/json" } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!res.ok || !data.ok || data.result === undefined) {
      throw new Error(`Telegram API ${method} failed (${res.status}): ${data.description ?? "unknown"}`);
    }
    return data.result;
  }

  async getMe(): Promise<{ id: number; username: string }> {
    const me = await this.call<{ id: number; username?: string }>("getMe");
    if (!me.username) {
      throw new Error("Bot has no username");
    }
    return { id: me.id, username: me.username };
  }

  async getFile(fileId: string): Promise<{ file_path: string; file_size?: number }> {
    const res = await this.call<{ file_path?: string; file_size?: number }>("getFile", {
      file_id: fileId,
    });
    if (!res.file_path) {
      throw new Error("Telegram getFile returned no file_path");
    }
    return { file_path: res.file_path, file_size: res.file_size };
  }

  async downloadFile(filePath: string): Promise<Buffer> {
    const res = await this.fetchImpl(`${this.fileBaseUrl}/${filePath}`, {
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      throw new Error(`Telegram file download failed (${res.status})`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  async sendMessage(params: {
    chatId: number;
    text: string;
    replyToMessageId?: number;
    parseMode?: "HTML";
    replyMarkup?: Record<string, unknown>;
  }): Promise<TelegramMessage> {
    const body: Record<string, unknown> = {
      chat_id: params.chatId,
      text: params.text,
    };
    if (params.replyToMessageId !== undefined) {
      body.reply_parameters = { message_id: params.replyToMessageId, allow_sending_without_reply: true };
    }
    if (params.parseMode) {
      body.parse_mode = params.parseMode;
    }
    if (params.replyMarkup) {
      body.reply_markup = params.replyMarkup;
    }
    return this.call<TelegramMessage>("sendMessage", body);
  }

  async editMessageText(params: {
    chatId: number;
    messageId: number;
    text: string;
    parseMode?: "HTML";
    replyMarkup?: Record<string, unknown>;
  }): Promise<void> {
    const body: Record<string, unknown> = {
      chat_id: params.chatId,
      message_id: params.messageId,
      text: params.text,
    };
    if (params.parseMode) {
      body.parse_mode = params.parseMode;
    }
    if (params.replyMarkup !== undefined) {
      body.reply_markup = params.replyMarkup;
    }
    await this.call("editMessageText", body);
  }

  async sendChatAction(chatId: number, action: "typing"): Promise<void> {
    await this.call("sendChatAction", { chat_id: chatId, action });
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    const body: Record<string, unknown> = { callback_query_id: callbackQueryId };
    if (text) {
      body.text = text;
    }
    await this.call("answerCallbackQuery", body);
  }
}

export async function sendSolutionReply(
  tg: TelegramApi,
  chatId: number,
  statusMsgId: number,
  replyToMsgId: number,
  rawAnswer: string,
): Promise<void> {
  const htmlAnswer = markdownToSafeHtml(rawAnswer);
  const htmlChunks = splitTelegramMessage(htmlAnswer, 4000);
  const safeHtmlChunks = htmlChunks.length > 0 ? htmlChunks : ["Пустой ответ."];

  try {
    await tg.editMessageText({
      chatId,
      messageId: statusMsgId,
      text: safeHtmlChunks[0],
      parseMode: "HTML",
    });
    for (const extra of safeHtmlChunks.slice(1)) {
      await tg.sendMessage({
        chatId,
        text: extra,
        replyToMessageId: replyToMsgId,
        parseMode: "HTML",
      });
    }
    return;
  } catch {
    // Fallback to plain text if HTML tags got split across chunks
  }

  const plainChunks = splitTelegramMessage(rawAnswer, 4000);
  const safePlainChunks = plainChunks.length > 0 ? plainChunks : ["Пустой ответ."];
  try {
    await tg.editMessageText({
      chatId,
      messageId: statusMsgId,
      text: safePlainChunks[0],
    });
    for (const extra of safePlainChunks.slice(1)) {
      await tg.sendMessage({
        chatId,
        text: extra,
        replyToMessageId: replyToMsgId,
      });
    }
  } catch {
    for (const chunk of safePlainChunks) {
      await tg.sendMessage({
        chatId,
        text: chunk,
        replyToMessageId: replyToMsgId,
      });
    }
  }
}
