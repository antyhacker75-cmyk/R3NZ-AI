import pdfParse from "pdf-parse/lib/pdf-parse.js";
import mammoth from "mammoth";
import unzipper from "unzipper";
import PDFDocument from "pdfkit";
import archiver from "archiver";
import { PassThrough } from "node:stream";

const MAX_TEXT_CHARS = 24000;
const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "csv", "tsv", "xml", "html", "htm",
  "js", "mjs", "cjs", "ts", "jsx", "tsx", "py", "java", "kt", "kts",
  "c", "h", "cpp", "hpp", "cs", "go", "rs", "php", "rb", "sh", "bat",
  "yml", "yaml", "toml", "ini", "conf", "sql", "log", "css", "scss"
]);

function extensionOf(name) {
  return String(name || "").split(".").pop().toLowerCase();
}

function decodeText(buffer) {
  return new TextDecoder("utf-8", { fatal: false }).decode(buffer)
    .replace(/\u0000/g, "")
    .slice(0, MAX_TEXT_CHARS);
}

async function extractOne(buffer, filename) {
  const ext = extensionOf(filename);
  if (TEXT_EXTENSIONS.has(ext)) return decodeText(buffer);
  if (ext === "pdf") {
    const parsed = await pdfParse(buffer);
    return String(parsed.text || "").slice(0, MAX_TEXT_CHARS);
  }
  if (ext === "docx") {
    const parsed = await mammoth.extractRawText({ buffer });
    return String(parsed.value || "").slice(0, MAX_TEXT_CHARS);
  }
  throw new Error("Unsupported file type. Supported: TXT, MD, JSON, CSV, XML, source code, PDF, DOCX, and ZIP.");
}

export async function extractUploadedFile(buffer, filename) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("The uploaded file is empty.");
  if (buffer.length > 10 * 1024 * 1024) throw new Error("Files must be 10 MB or smaller.");

  const ext = extensionOf(filename);
  if (ext !== "zip") {
    const extracted = await extractOne(buffer, filename);
    return { text: extracted || "[No readable text was found in this file.]", files: 1 };
  }

  const directory = await unzipper.Open.buffer(buffer);
  const supported = [];
  let totalBytes = 0;
  for (const entry of directory.files) {
    if (entry.type !== "File") continue;
    const safePath = entry.path.replace(/\\/g, "/");
    if (safePath.startsWith("/") || safePath.split("/").includes("..")) continue;
    const entryExt = extensionOf(safePath);
    if (!TEXT_EXTENSIONS.has(entryExt) && !["pdf", "docx"].includes(entryExt)) continue;
    const uncompressedSize = Number(entry.vars?.uncompressedSize);
    if (!Number.isFinite(uncompressedSize) || uncompressedSize < 0 || uncompressedSize > 3 * 1024 * 1024) continue;
    totalBytes += uncompressedSize;
    if (totalBytes > 12 * 1024 * 1024 || supported.length >= 20) break;
    const content = await entry.buffer();
    supported.push({ name: safePath, content });
  }

  const sections = [];
  let remaining = MAX_TEXT_CHARS;
  for (const item of supported) {
    if (remaining <= 0) break;
    try {
      const extracted = await extractOne(item.content, item.name);
      const section = "\n--- " + item.name + " ---\n" + extracted.slice(0, remaining);
      sections.push(section);
      remaining -= section.length;
    } catch {
      // Skip unreadable archive entries; never execute archive contents.
    }
  }
  return {
    text: sections.join("\n").slice(0, MAX_TEXT_CHARS) ||
      "The ZIP archive contained no supported readable text files.",
    files: supported.length
  };
}

function safeFilename(name, fallback) {
  const cleaned = String(name || fallback).replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 80);
  return cleaned || fallback;
}

function pdfBuffer(content) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: "A4" });
    const chunks = [];
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const printable = String(content).slice(0, 50000).replace(/[^\\x09\\x0A\\x0D\\x20-\\xFF]/g, "?");
    doc.font("Courier").fontSize(9).text(printable, {
      width: 500,
      lineGap: 2
    });
    doc.end();
  });
}

function zipBuffer(filename, content) {
  return zipEntriesBuffer([{ path: filename, content: Buffer.from(String(content), "utf8") }]);
}

function zipEntriesBuffer(entries) {
  return new Promise((resolve, reject) => {
    const archive = archiver("zip", { zlib: { level: 6 } });
    const output = new PassThrough();
    const chunks = [];
    output.on("data", chunk => chunks.push(chunk));
    output.on("end", () => resolve(Buffer.concat(chunks)));
    output.on("error", reject);
    archive.on("error", reject);
    archive.pipe(output);
    for (const entry of entries) archive.append(entry.content, { name: entry.path });
    archive.finalize();
  });
}

export async function createExportFile(format, filename, content) {
  const ext = String(format || "txt").toLowerCase().replace(/^\./, "");
  const safe = safeFilename(filename, "r3nz-ai-export");
  const base = safe.replace(/\.[^.]+$/, "") || "r3nz-ai-export";
  const text = String(content || "").slice(0, 50000);
  if (!text) throw new Error("There is no assistant response to export yet.");

  if (ext === "pdf") {
    return { filename: base + ".pdf", mimeType: "application/pdf", buffer: await pdfBuffer(text) };
  }
  if (ext === "zip") {
    return { filename: base + ".zip", mimeType: "application/zip", buffer: await zipBuffer(base + ".txt", text) };
  }
  const types = {
    txt: "text/plain; charset=utf-8",
    md: "text/markdown; charset=utf-8",
    json: "application/json",
    csv: "text/csv; charset=utf-8"
  };
  if (!types[ext]) throw new Error("Export formats: txt, md, json, csv, pdf, zip.");
  return { filename: base + "." + ext, mimeType: types[ext], buffer: Buffer.from(text, "utf8") };
}


const GENERATED_EXTENSIONS = new Set([
  "txt", "md", "html", "htm", "css", "js", "json", "csv", "xml",
  "yaml", "yml", "toml", "sql", "py", "java", "kt", "c", "cpp", "pdf",
  "h", "hpp", "php", "sh", "svg", "xml"
]);

export async function createAiArtifact(spec) {
  if (!spec || typeof spec !== "object" || !Array.isArray(spec.files) || !spec.files.length) {
    throw new Error("The AI did not return a valid file package.");
  }
  if (spec.files.length > 30) throw new Error("A generated package can contain at most 30 files.");

  const files = [];
  let total = 0;
  for (const item of spec.files) {
    if (!item || typeof item.path !== "string" || typeof item.content !== "string") continue;
    const path = item.path.replace(/\\/g, "/").replace(/^\.\//, "");
    const parts = path.split("/");
    if (!path || path.startsWith("/") || parts.some(part => !part || part === "." || part === "..")) continue;
    const ext = extensionOf(path);
    if (!GENERATED_EXTENSIONS.has(ext)) continue;
    const buffer = Buffer.from(item.content, "utf8");
    total += buffer.length;
    if (buffer.length > 2 * 1024 * 1024 || total > 8 * 1024 * 1024) {
      throw new Error("Generated files exceed the 8 MB package limit.");
    }
    files.push({ path, content: buffer });
  }
  if (!files.length) throw new Error("The AI package contained no supported files.");

  const base = safeFilename(spec.name || "r3nz-ai-created", "r3nz-ai-created").replace(/\.[^.]+$/, "");
  if (files.length === 1) {
    const item = files[0];
    const ext = extensionOf(item.path);
    if (ext === "pdf") {
      return { filename: base + ".pdf", mimeType: "application/pdf", buffer: await pdfBuffer(item.content.toString("utf8")) };
    }
    const mimeTypes = {
      txt: "text/plain; charset=utf-8", md: "text/markdown; charset=utf-8",
      html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
      css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
      json: "application/json", csv: "text/csv; charset=utf-8",
      svg: "image/svg+xml", xml: "application/xml"
    };
    return {
      filename: safeFilename(item.path.split("/").pop(), base + ".txt"),
      mimeType: mimeTypes[ext] || "text/plain; charset=utf-8",
      buffer: item.content
    };
  }

  return {
    filename: base + ".zip",
    mimeType: "application/zip",
    buffer: await zipEntriesBuffer(files)
  };
}
