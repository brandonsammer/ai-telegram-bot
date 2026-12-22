// TypeScript | lib/docParser.ts | ai-telegram-bot
import path from "node:path";
import CFB from "cfb";
import JSZip from "jszip";
import WordExtractor from "word-extractor";

export type SupportedKind = "image" | "pdf" | "docx" | "doc" | "pptx" | "ppt";

export interface InlinePart {
  mimeType: string;
  data: Buffer;
}

export interface ParsedAttachment {
  kind: SupportedKind;
  label: string;
  textBlocks: string[];
  inlineParts: InlinePart[];
}

const MAX_EXTRACTED_CHARS = 120_000;
const MAX_EMBEDDED_IMAGES = 6;
const MAX_EMBEDDED_IMAGE_BYTES = 4 * 1024 * 1024;

const IMAGE_EXT_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
};

const DOCX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
const DOC_MIMES = new Set(["application/msword", "application/x-msword"]);
const PPTX_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
const PPT_MIMES = new Set(["application/vnd.ms-powerpoint", "application/mspowerpoint"]);

function getExt(fileName?: string): string {
  if (!fileName) {
    return "";
  }
  return path.extname(fileName).toLowerCase();
}

export function detectFileKind(
  fileName?: string,
  mimeType?: string,
  buffer?: Buffer,
): SupportedKind | null {
  const ext = getExt(fileName);
  const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();

  const isZipMagic =
    buffer !== undefined &&
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04;

  if (ext in IMAGE_EXT_MIME || mime.startsWith("image/")) {
    return "image";
  }
  if (ext === ".pdf" || mime === "application/pdf") {
    return "pdf";
  }
  if (ext === ".docx" || DOCX_MIMES.has(mime) || (ext === ".doc" && isZipMagic)) {
    return "docx";
  }
  if (ext === ".pptx" || PPTX_MIMES.has(mime) || (ext === ".ppt" && isZipMagic)) {
    return "pptx";
  }
  if (ext === ".doc" || DOC_MIMES.has(mime)) {
    return "doc";
  }
  if (ext === ".ppt" || PPT_MIMES.has(mime)) {
    return "ppt";
  }
  return null;
}

export function isSupportedAttachment(fileName?: string, mimeType?: string): boolean {
  return detectFileKind(fileName, mimeType) !== null;
}

function decodeXmlEntities(xmlText: string): string {
  return xmlText
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
}

function extractXmlText(xml: string, mode: "word" | "ppt"): string {
  let formatted = xml;
  if (mode === "word") {
    formatted = formatted
      .replace(/<\/w:tc>/g, "\t")
      .replace(/<\/w:tr>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<w:br[^>]*\/>/g, "\n")
      .replace(/<w:tab[^>]*\/>/g, "\t");
  } else {
    formatted = formatted
      .replace(/<\/a:p>/g, "\n")
      .replace(/<a:br[^>]*\/>/g, "\n")
      .replace(/<\/a:tc>/g, "\t")
      .replace(/<\/a:tr>/g, "\n");
  }
  const stripped = formatted.replace(/<[^>]+>/g, "");
  return decodeXmlEntities(stripped)
    .replace(/\s*\t\s*/g, "\t")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function extractMediaFromZip(zip: JSZip, prefix: string): Promise<InlinePart[]> {
  const parts: InlinePart[] = [];
  const entries = Object.keys(zip.files)
    .filter((name) => name.startsWith(prefix) && !zip.files[name].dir)
    .sort();

  for (const name of entries) {
    if (parts.length >= MAX_EMBEDDED_IMAGES) {
      break;
    }
    const ext = path.extname(name).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
      continue;
    }
    const buf = await zip.files[name].async("nodebuffer");
    if (buf.length === 0 || buf.length > MAX_EMBEDDED_IMAGE_BYTES) {
      continue;
    }
    const mimeType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    parts.push({ mimeType, data: buf });
  }
  return parts;
}

function sortByNumericSuffix(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const numA = Number.parseInt(/(\d+)\.xml$/i.exec(a)?.[1] ?? "0", 10);
    const numB = Number.parseInt(/(\d+)\.xml$/i.exec(b)?.[1] ?? "0", 10);
    if (numA !== numB) {
      return numA - numB;
    }
    return a.localeCompare(b);
  });
}

async function parseDocx(buffer: Buffer, fileName: string): Promise<ParsedAttachment> {
  const zip = await JSZip.loadAsync(buffer);
  const xmlPaths = [
    "word/document.xml",
    ...Object.keys(zip.files).filter((p) => /^word\/header\d+\.xml$/i.test(p)).sort(),
    ...Object.keys(zip.files).filter((p) => /^word\/footer\d+\.xml$/i.test(p)).sort(),
    "word/footnotes.xml",
    "word/endnotes.xml",
  ];

  const sections: string[] = [];
  for (const xmlPath of xmlPaths) {
    const file = zip.file(xmlPath);
    if (!file) {
      continue;
    }
    const xml = await file.async("string");
    const text = extractXmlText(xml, "word");
    if (text) {
      sections.push(text);
    }
  }

  const inlineParts = await extractMediaFromZip(zip, "word/media/");
  const combined = sections.join("\n\n").trim();

  return {
    kind: "docx",
    label: fileName || "document.docx",
    textBlocks: combined ? [capText(`Содержимое DOCX (${fileName}):\n${combined}`)] : [],
    inlineParts,
  };
}

async function parsePptx(buffer: Buffer, fileName: string): Promise<ParsedAttachment> {
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = sortByNumericSuffix(
    Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p)),
  );
  const notePaths = new Map<string, string>();
  for (const p of Object.keys(zip.files)) {
    const match = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i.exec(p);
    if (match) {
      notePaths.set(match[1], p);
    }
  }

  const slideTexts: string[] = [];
  for (const slidePath of slidePaths) {
    const num = /(\d+)\.xml$/i.exec(slidePath)?.[1] ?? "?";
    const slideXml = await zip.file(slidePath)!.async("string");
    const body = extractXmlText(slideXml, "ppt");
    let block = body ? `--- Слайд ${num} ---\n${body}` : "";

    const notePath = notePaths.get(num);
    if (notePath) {
      const noteXml = await zip.file(notePath)!.async("string");
      const noteText = extractXmlText(noteXml, "ppt");
      if (noteText) {
        block += `${block ? "\n" : `--- Слайд ${num} ---\n`}[Заметки]: ${noteText}`;
      }
    }
    if (block) {
      slideTexts.push(block);
    }
  }

  const inlineParts = await extractMediaFromZip(zip, "ppt/media/");
  const combined = slideTexts.join("\n\n").trim();

  return {
    kind: "pptx",
    label: fileName || "presentation.pptx",
    textBlocks: combined ? [capText(`Содержимое PPTX (${fileName}):\n${combined}`)] : [],
    inlineParts,
  };
}

function stripRtfMetadataGroups(rtf: string): string {
  const skipPrefixes = ["{\\*", "{\\fonttbl", "{\\colortbl", "{\\stylesheet", "{\\info"];
  let out = "";
  let i = 0;
  while (i < rtf.length) {
    const matched = skipPrefixes.some((prefix) => rtf.startsWith(prefix, i));
    if (matched) {
      let depth = 0;
      while (i < rtf.length) {
        if (rtf[i] === "{") depth++;
        else if (rtf[i] === "}") {
          depth--;
          if (depth <= 0) {
            i++;
            break;
          }
        }
        i++;
      }
      out += " ";
    } else {
      out += rtf[i];
      i++;
    }
  }
  return out;
}

function fallbackDocText(buffer: Buffer): string {
  const headAscii = buffer.subarray(0, 64).toString("latin1");
  // RTF-документ, сохранённый как .doc
  if (headAscii.includes("{\\rtf")) {
    const raw = stripRtfMetadataGroups(buffer.toString("latin1"));
    const withUnicode = raw.replace(/\\u(-?\d+)\??/g, (_m, codeStr: string) => {
      let code = Number.parseInt(codeStr, 10);
      if (code < 0) code += 65536;
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    });
    const decodedHex = withUnicode.replace(/\\'([0-9a-fA-F]{2})/g, (_m, hex: string) => {
      const byte = Number.parseInt(hex, 16);
      return decodeWin1251(Uint8Array.of(byte));
    });
    return decodedHex
      .replace(/\\(?:par|line)\b ?/g, "\n")
      .replace(/\\[a-zA-Z]+-?\d* ?/g, " ")
      .replace(/[{}]/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  // HTML, сохранённый как .doc
  if (/<html|<body|<p/i.test(buffer.subarray(0, 512).toString("utf8"))) {
    return buffer
      .toString("utf8")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // Грубое извлечение читаемых UTF-16LE или Windows-1251 фрагментов
  const cp1251 = new TextDecoder("windows-1251").decode(buffer);
  const matches = cp1251.match(/[А-Яа-яЁёA-Za-z0-9][А-Яа-яЁёA-Za-z0-9\s.,:;!?()\-+=/№%"'«»]{8,}/g);
  return matches ? matches.join("\n").trim() : "";
}

async function parseDoc(buffer: Buffer, fileName: string): Promise<ParsedAttachment> {
  const parts: string[] = [];
  try {
    const extractor = new WordExtractor();
    const doc = await extractor.extract(buffer);
    const body = doc.getBody({ includeHeadersAndFooters: true })?.trim();
    const textboxes = doc.getTextboxes({ includeHeadersAndFooters: true })?.trim();
    const footnotes = doc.getFootnotes()?.trim();
    const endnotes = doc.getEndnotes()?.trim();

    for (const chunk of [body, textboxes, footnotes, endnotes]) {
      if (chunk) {
        parts.push(chunk);
      }
    }
  } catch {
    const fallback = fallbackDocText(buffer);
    if (fallback) {
      parts.push(fallback);
    }
  }

  const combined = parts.join("\n\n").trim();
  return {
    kind: "doc",
    label: fileName || "document.doc",
    textBlocks: combined ? [capText(`Содержимое DOC (${fileName}):\n${combined}`)] : [],
    inlineParts: [],
  };
}

function decodeWin1251(bytes: Uint8Array): string {
  try {
    return new TextDecoder("windows-1251").decode(bytes);
  } catch {
    return Buffer.from(bytes).toString("latin1");
  }
}

function walkPptRecords(buf: Buffer, start: number, end: number, out: string[]): void {
  let offset = start;
  while (offset + 8 <= end) {
    const verAndInstance = buf.readUInt16LE(offset);
    const recType = buf.readUInt16LE(offset + 2);
    const recLen = buf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + recLen;

    if (payloadEnd > end || recLen > end - payloadStart) {
      break;
    }

    const recVer = verAndInstance & 0x0f;
    if (recVer === 0x0f) {
      walkPptRecords(buf, payloadStart, payloadEnd, out);
    } else if (recType === 0x0fa0) {
      // TextCharsAtom (UTF-16LE)
      const text = buf
        .subarray(payloadStart, payloadEnd)
        .toString("utf16le")
        .replace(/\r/g, "\n")
        .trim();
      if (text) {
        out.push(text);
      }
    } else if (recType === 0x0fa8) {
      // TextBytesAtom (single-byte, usually cp1251/latin1)
      const text = decodeWin1251(buf.subarray(payloadStart, payloadEnd))
        .replace(/\r/g, "\n")
        .trim();
      if (text) {
        out.push(text);
      }
    }

    offset = payloadEnd;
  }
}

function parsePpt(buffer: Buffer, fileName: string): ParsedAttachment {
  const container = CFB.read(buffer, { type: "buffer" });
  const entry =
    CFB.find(container, "/PowerPoint Document") ??
    CFB.find(container, "PowerPoint Document");

  const texts: string[] = [];
  if (entry && entry.content) {
    const streamBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content as Uint8Array);
    walkPptRecords(streamBuf, 0, streamBuf.length, texts);
  }

  const deduped: string[] = [];
  for (const item of texts) {
    if (item && deduped[deduped.length - 1] !== item) {
      deduped.push(item);
    }
  }
  const combined = deduped.join("\n").trim();

  return {
    kind: "ppt",
    label: fileName || "presentation.ppt",
    textBlocks: combined ? [capText(`Содержимое PPT (${fileName}):\n${combined}`)] : [],
    inlineParts: [],
  };
}

function capText(text: string): string {
  if (text.length <= MAX_EXTRACTED_CHARS) {
    return text;
  }
  return (
    text.slice(0, MAX_EXTRACTED_CHARS) +
    "\n\n[...текст документа обрезан из-за ограничения длины...]"
  );
}

export async function parseAttachment(
  buffer: Buffer,
  fileName?: string,
  mimeType?: string,
): Promise<ParsedAttachment> {
  const kind = detectFileKind(fileName, mimeType, buffer);
  if (!kind) {
    throw new Error(`Неподдерживаемый тип файла: ${fileName ?? mimeType ?? "unknown"}`);
  }

  const label = fileName ?? `file.${kind}`;
  if (kind === "image") {
    const ext = getExt(fileName);
    const resolvedMime =
      (mimeType && mimeType.startsWith("image/") ? mimeType : undefined) ??
      IMAGE_EXT_MIME[ext] ??
      "image/jpeg";
    return {
      kind: "image",
      label,
      textBlocks: [],
      inlineParts: [{ mimeType: resolvedMime, data: buffer }],
    };
  }

  if (kind === "pdf") {
    return {
      kind: "pdf",
      label,
      textBlocks: [],
      inlineParts: [{ mimeType: "application/pdf", data: buffer }],
    };
  }

  if (kind === "docx") {
    return parseDocx(buffer, label);
  }
  if (kind === "pptx") {
    return parsePptx(buffer, label);
  }
  if (kind === "doc") {
    return parseDoc(buffer, label);
  }
  return parsePpt(buffer, label);
}
