import { z } from "zod";
import { restoreLibrary } from "./db";

const id = z.string().min(1);
const text = z.string();
const count = z.number().int().nonnegative();
const pageNumber = z.number().int().positive();
const optionalText = text.optional();
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const source = z.enum(["auto", "en", "ja", "es", "ru", "zh", "ko", "pt"]);
const target = source.exclude(["auto"]);
const coordinate = z.object({
  projectId: id, pageNumber, paragraphIndex: count, lineRange: text,
  lineStart: count, lineEnd: count, box2d: box.optional(),
});
const language = z.object({
  code: text, name: text, confidence: z.number(), needsConfirmation: z.boolean(),
  alternativeCandidates: z.array(z.object({ code: text, name: text, confidence: z.number() })),
});
const segment = z.object({
  id, pageNumber, paragraphIndex: count, lineRange: text,
  readingOrder: count.optional(), regionType: optionalText, box2d: box.optional(),
  coordinate: coordinate.optional(), originalText: text, translatedText: text,
  editedTranslation: optionalText, uncertaintyNote: optionalText, reviewedAt: count.optional(),
  reviewStatus: z.enum(["unreviewed", "reviewed", "flagged_uncertain", "approved"]).optional(),
  keyTerms: z.array(z.object({ sourceTerm: text, translatedTerm: text, uncertain: z.boolean(), note: optionalText })),
});
const page = z.object({
  pageNumber, sourceFileName: optionalText,
  status: z.enum(["pending", "processing", "done", "error"]),
  extractionMode: z.enum(["text", "ocr_vision"]), detectedLanguage: language.optional(),
  languageConfirmedByUser: z.boolean().optional(), segments: z.array(segment),
  pageSummary: optionalText, errorMessage: optionalText,
  imageDataUrl: z.string().regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/).optional(),
  illustrationOnly: z.boolean().optional(),
});
const project = z.object({
  id, title: text, fileName: text, fileSizeBytes: count,
  kind: z.enum(["pdf_auto", "pdf_scan", "docx", "text", "manga_image"]),
  readingDirection: z.enum(["rtl_manga", "ltr_comic"]).optional(),
  totalPages: pageNumber, processedPages: count,
  sourceLanguage: source, confirmedSourceLanguage: optionalText, targetLanguage: target,
  cadence: z.enum(["conservative", "balanced", "fast"]), startPage: pageNumber, endPage: pageNumber,
  status: z.enum(["idle", "running", "paused", "awaiting_language", "completed", "error"]),
  pendingLanguageCheck: z.object({ pageNumber, detected: language }).optional(),
  errorMessage: optionalText, createdAt: count, updatedAt: count, pages: z.array(page),
}).refine((value) => value.pages.length === value.totalPages &&
  value.pages.every((item, index) => item.pageNumber === index + 1 &&
    item.segments.every((part) => part.pageNumber === item.pageNumber)) &&
  value.startPage <= value.endPage && value.endPage <= value.totalPages);

const library = z.object({
  format: z.literal("poliglota-studio"),
  version: z.literal(1),
  projects: z.array(project),
  wordBank: z.array(z.object({
    id, sourceTerm: text, targetTerm: text, sourceLanguage: text, targetLanguage: text,
    readingOrPronunciation: optionalText, partOfSpeech: optionalText, note: optionalText,
    confirmed: z.boolean(), derivedFromReview: z.boolean().optional(), createdAt: count,
    occurrences: z.array(z.object({
      projectId: id, projectTitle: text, pageNumber, paragraphIndex: count, lineRange: text, snippet: text,
    })),
  })),
  reviewFlags: z.array(z.object({
    id, projectId: id, segmentId: id, coordinate,
    reason: z.enum(["lexical_ambiguity", "idiom", "ocr_noise", "language_mix", "user_flagged"]),
    flaggedTerm: optionalText, note: text, status: z.enum(["open", "resolved"]),
    createdAt: count, resolvedAt: count.optional(), resolvedTranslation: optionalText,
  })),
});

export function createBackup(data: Parameters<typeof restoreLibrary>[0]): Blob {
  return new Blob([JSON.stringify({ format: "poliglota-studio", version: 1, ...data })], {
    type: "application/json",
  });
}

export async function readBackup(file: File): Promise<Parameters<typeof restoreLibrary>[0]> {
  const parsed: unknown = JSON.parse(await file.text());
  return library.parse(parsed);
}
