// TypeScript | lib/mediaGroupBuffer.ts | ai-telegram-bot
import type { TelegramMessage } from "./telegram.js";

interface GroupEntry {
  messages: TelegramMessage[];
  timer: ReturnType<typeof setTimeout>;
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
  onFlush: (messages: TelegramMessage[]) => Promise<void>;
}

export class MediaGroupBuffer {
  private readonly groups = new Map<string, GroupEntry>();

  add(
    chatId: number,
    mediaGroupId: string,
    message: TelegramMessage,
    onFlush: (messages: TelegramMessage[]) => Promise<void>,
    delayMs = 1200,
  ): Promise<void> {
    const key = `${chatId}:${mediaGroupId}`;
    const existing = this.groups.get(key);

    if (existing) {
      clearTimeout(existing.timer);
      existing.messages.push(message);
      existing.onFlush = onFlush;
      existing.timer = setTimeout(() => {
        void this.flush(key);
      }, delayMs);
      return existing.promise;
    }

    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const timer = setTimeout(() => {
      void this.flush(key);
    }, delayMs);

    this.groups.set(key, {
      messages: [message],
      timer,
      promise,
      resolve,
      reject,
      onFlush,
    });

    return promise;
  }

  private async flush(key: string): Promise<void> {
    const entry = this.groups.get(key);
    if (!entry) {
      return;
    }
    this.groups.delete(key);

    const sorted = [...entry.messages].sort((a, b) => a.message_id - b.message_id);
    try {
      await entry.onFlush(sorted);
      entry.resolve();
    } catch (err) {
      entry.reject(err);
    }
  }

  clear(): void {
    for (const entry of this.groups.values()) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
    this.groups.clear();
  }
}
