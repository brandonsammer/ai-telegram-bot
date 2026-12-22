// TypeScript | lib/types.d.ts | ai-telegram-bot

declare module "word-extractor" {
  export interface WordDocument {
    getBody(options?: { includeHeadersAndFooters?: boolean }): string;
    getHeaders(options?: { includeFooters?: boolean }): string;
    getFootnotes(): string;
    getEndnotes(): string;
    getTextboxes(options?: { includeHeadersAndFooters?: boolean }): string;
  }

  export default class WordExtractor {
    extract(input: string | Buffer): Promise<WordDocument>;
  }
}
