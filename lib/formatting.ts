// TypeScript | lib/formatting.ts | ai-telegram-bot

export interface TelegramEntityLike {
  type: string;
  offset: number;
  length: number;
  user?: { id?: number };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasBotMention(
  text: string | undefined,
  entities: TelegramEntityLike[] | undefined,
  botUsername: string,
  botId?: number,
): boolean {
  if (!text || !botUsername) {
    return false;
  }
  const cleanUser = botUsername.replace(/^@/, "").toLowerCase();
  const targetMention = `@${cleanUser}`;

  if (entities && entities.length > 0) {
    for (const entity of entities) {
      if (entity.type === "mention") {
        const segment = text.slice(entity.offset, entity.offset + entity.length).toLowerCase();
        if (segment === targetMention) {
          return true;
        }
      } else if (entity.type === "text_mention" && botId !== undefined) {
        if (entity.user?.id === botId) {
          return true;
        }
      }
    }
  }

  const regex = new RegExp(`(?<!\\w)${escapeRegExp(targetMention)}(?!\\w)`, "i");
  return regex.test(text);
}

export function stripBotMention(text: string | undefined, botUsername: string): string {
  if (!text) {
    return "";
  }
  const cleanUser = botUsername.replace(/^@/, "");
  const regex = new RegExp(`(?<!\\w)@${escapeRegExp(cleanUser)}(?!\\w)`, "gi");
  const stripped = text.replace(regex, " ");
  return stripped
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function markdownToSafeHtml(text: string): string {
  if (!text) {
    return "";
  }
  const escaped = escapeHtml(text);
  const placeholders = new Map<string, string>();
  let counter = 0;

  const stash = (replacement: string): string => {
    const token = `\u0000PH${counter++}\u0000`;
    placeholders.set(token, replacement);
    return token;
  };

  let result = escaped.replace(/```(?:[a-zA-Z0-9_+-]+)?\n?([\s\S]*?)```/g, (_m, body: string) => {
    return stash(`<pre>${body.replace(/^\r?\n|\r?\n$/g, "")}</pre>`);
  });

  result = result.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    return stash(`<code>${code}</code>`);
  });

  result = result.replace(/^[ \t]*#{1,6}[ \t]+(.+)$/gm, "<b>$1</b>");
  result = result.replace(/^([ \t]*)[*-][ \t]+/gm, "$1• ");
  result = result.replace(/\*\*([\s\S]+?)\*\*/g, "<b>$1</b>");

  for (const [token, value] of placeholders.entries()) {
    result = result.replace(token, value);
  }
  return result;
}

export function splitTelegramMessage(text: string, maxLen = 4000): string[] {
  if (maxLen <= 0) {
    throw new Error("maxLen must be > 0");
  }
  if (!text) {
    return [];
  }
  if (text.length <= maxLen) {
    return [text];
  }

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let splitAt = -1;

    for (const sep of ["\n\n", "\n", " "]) {
      const idx = window.lastIndexOf(sep);
      if (idx > Math.floor(maxLen / 4)) {
        splitAt = idx + sep.length;
        break;
      }
    }
    if (splitAt <= 0) {
      splitAt = maxLen;
    }

    const chunk = remaining.slice(0, splitAt).trimEnd();
    if (chunk.length > 0) {
      chunks.push(chunk);
    }
    remaining = remaining.slice(splitAt).trimStart();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}
