import {
  startBackgroundKeepAlive,
  stopBackgroundKeepAlive,
  updateBackgroundKeepAlive,
} from "../lib/backgroundKeepAlive";
import { downloadFile } from "../lib/download";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  Edit3,
  FileText,
  FolderDown,
  FolderOpen,
  Image as ImageIcon,
  ImageOff,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Upload,
} from "lucide-react";
import { createSampleJapaneseMangaFile, renderTranslatedImageOverlay } from "../lib/canvasExport";
import {
  extractSinglePagePayload,
  formatFileSize,
  isSupportedImageFile,
  loadFilesAsDocumentSource,
  loadRawTextAsDocumentSource,
  sortImageFilesNaturally,
  type LoadedDocumentSource,
  type ParagraphChunk,
} from "../lib/documentEngine";
import {
  exportTranslatedDocx,
  exportTranslatedImagesZip,
  exportTranslatedPdf,
} from "../lib/exportEngine";
import {
  matchWordBankTermsInSegment,
  translateTextsWithoutAi,
} from "../lib/machineTranslate";
import { runLocalOcrOnImage, terminateOcrWorkers } from "../lib/ocrEngine";
import {
  buildSegmentCoordinate,
  getDisplayTranslation,
  updateSegmentReview,
} from "../lib/reviewEngine";
import { MangaBatchImporter, type QueuedMangaPage } from "./MangaBatchImporter";
import {
  getLanguageLabel,
  SOURCE_LANGUAGE_OPTIONS,
  TARGET_LANGUAGES,
  type CadenceMode,
  type LanguageCode,
  type MangaReadingDirection,
  type TranslatedPage,
  type TranslatedSegment,
  type TranslationProject,
  type WordBankEntry,
  type WordOccurrence,
} from "../types/translation";

interface DocumentWorkspaceProps {
  projects: TranslationProject[];
  activeProjectId: string | null;
  wordBank: WordBankEntry[];
  highlightLocation: { projectId: string; pageNumber: number; paragraphIndex: number } | null;
  onSelectProject: (id: string) => void;
  onSaveProject: (project: TranslationProject) => Promise<boolean>;
  onInspectTerm: (payload: {
    term: string;
    initialTranslation?: string;
    contextSentence: string;
    sourceLanguage: string;
    targetLanguage: string;
    occurrence: WordOccurrence;
  }) => void;
  onClearHighlight: () => void;
  onOpenReview: () => void;
}

const CADENCE_DELAY_MS: Record<CadenceMode, number> = {
  conservative: 800,
  balanced: 260,
  fast: 60,
};

function parsePageRanges(input: string, maxPages: number): Set<number> {
  const result = new Set<number>();
  const parts = input.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = part.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (rangeMatch) {
      const a = Math.max(1, Number(rangeMatch[1]));
      const b = Math.min(maxPages, Number(rangeMatch[2]));
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end; p++) result.add(p);
      continue;
    }
    const num = Number(part);
    if (Number.isInteger(num) && num >= 1 && num <= maxPages) {
      result.add(num);
    }
  }
  return result;
}

function buildSegmentsFromChunks(
  projectId: string,
  pageNumber: number,
  chunks: ParagraphChunk[],
  translations: string[],
  targetLanguage: string,
  wordBank: WordBankEntry[],
  sourceLanguage?: string
): TranslatedSegment[] {
  return chunks.map((chunk, idx) => {
    const segment: TranslatedSegment = {
      id: `${projectId}-p${pageNumber}-r${chunk.paragraphIndex}`,
      pageNumber,
      paragraphIndex: chunk.paragraphIndex,
      lineRange: chunk.lineRange,
      readingOrder: chunk.readingOrder,
      regionType: chunk.regionType,
      box2d: chunk.box2d,
      originalText: chunk.text,
      translatedText: translations[idx] ?? "",
      reviewStatus: "unreviewed",
      keyTerms: matchWordBankTermsInSegment(chunk.text, targetLanguage, wordBank, sourceLanguage),
    };
    return {
      ...segment,
      coordinate: buildSegmentCoordinate(projectId, segment),
    };
  });
}

async function prepareProjectPagesManual(
  project: TranslationProject,
  source: LoadedDocumentSource
): Promise<TranslationProject> {
  if (source.totalPages !== project.totalPages) {
    throw new Error("O arquivo selecionado tem um número de páginas diferente do projeto.");
  }

  const pages = [...project.pages];
  for (let pageNumber = project.startPage; pageNumber <= project.endPage; pageNumber++) {
    const page = pages[pageNumber - 1];
    if (page.status === "done") {
      if ((page.extractionMode === "ocr_vision" || source.pdfDoc) && !page.imageDataUrl) {
        const payload = await extractSinglePagePayload(
          source,
          pageNumber,
          page.extractionMode === "ocr_vision",
          { includePdfPreview: source.totalPages <= 35 }
        );
        pages[pageNumber - 1] = { ...page, imageDataUrl: payload.previewDataUrl };
      }
      continue;
    }

    const payload = await extractSinglePagePayload(source, pageNumber, source.kind === "pdf_scan");
    const paragraphs: ParagraphChunk[] =
      payload.mode === "text"
        ? payload.paragraphs ?? []
        : [{ paragraphIndex: 1, lineRange: "1", text: "" }];

    const segments = buildSegmentsFromChunks(
      project.id,
      pageNumber,
      paragraphs,
      paragraphs.map(() => ""),
      project.targetLanguage,
      []
    );

    pages[pageNumber - 1] = {
      ...page,
      status: "done",
      extractionMode: payload.mode,
      segments,
      imageDataUrl: payload.previewDataUrl,
      errorMessage: undefined,
    };
  }

  return {
    ...project,
    pages,
    processedPages: pages.filter((page) => page.status === "done").length,
    status: "completed",
    pendingLanguageCheck: undefined,
    errorMessage: undefined,
    updatedAt: Date.now(),
  };
}

export const DocumentWorkspace: React.FC<DocumentWorkspaceProps> = ({
  projects,
  activeProjectId,
  wordBank,
  highlightLocation,
  onSelectProject,
  onSaveProject,
  onInspectTerm,
  onClearHighlight,
  onOpenReview,
}) => {
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || null,
    [projects, activeProjectId]
  );

  // Live file sources kept in memory per project ID (never duplicated in IndexedDB)
  const sourcesRef = useRef<Map<string, LoadedDocumentSource>>(new Map());
  const wordBankRef = useRef<WordBankEntry[]>(wordBank);
  wordBankRef.current = wordBank;

  // Automatic cadenced translation run controls
  const [runningProjectId, setRunningProjectId] = useState<string | null>(null);
  const [autoProgressNote, setAutoProgressNote] = useState<string | null>(null);
  const [autoRunError, setAutoRunError] = useState<string | null>(null);
  const pauseRequestedRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const [confirmLangChoice, setConfirmLangChoice] = useState<Exclude<LanguageCode, "auto">>("en");

  // New upload composer state
  const [composerOpen, setComposerOpen] = useState(projects.length === 0);
  const [inputTab, setInputTab] = useState<"file" | "manga_batch" | "text">("file");
  const [pastedTitle, setPastedTitle] = useState("");
  const [pastedText, setPastedText] = useState("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [mangaBatchPages, setMangaBatchPages] = useState<QueuedMangaPage[]>([]);
  const [mangaTaskTitle, setMangaTaskTitle] = useState("");
  const [mangaReadingDirection, setMangaReadingDirection] =
    useState<MangaReadingDirection>("rtl_manga");
  const [sourceLang, setSourceLang] = useState<LanguageCode>("auto");
  const [targetLang, setTargetLang] = useState<Exclude<LanguageCode, "auto">>("pt");
  const [cadence, setCadence] = useState<CadenceMode>("balanced");
  const [treatPdfAsImages, setTreatPdfAsImages] = useState(false);
  const [pageRangeStart, setPageRangeStart] = useState(1);
  const [pageRangeEnd, setPageRangeEnd] = useState<number | "">("");
  const [skipPagesInput, setSkipPagesInput] = useState("");
  const [loadingFile, setLoadingFile] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  // Reader state
  const [selectedPageNum, setSelectedPageNum] = useState(1);
  const [imageViewMode, setImageViewMode] = useState<"side_by_side" | "overlay" | "text_only">(
    "side_by_side"
  );
  const [hoveredSegmentId, setHoveredSegmentId] = useState<string | null>(null);
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [editingSegmentText, setEditingSegmentText] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [manualTermInput, setManualTermInput] = useState<{
    segment: TranslatedSegment;
    text: string;
  } | null>(null);
  const [isExportingImage, setIsExportingImage] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [reattachError, setReattachError] = useState<string | null>(null);
  const [reattaching, setReattaching] = useState(false);
  const [exportPartial, setExportPartial] = useState(false);
  const [exportQuality, setExportQuality] = useState<"standard" | "high">(() => {
    try {
      return localStorage.getItem("poliglota:exportQuality") === "high" ? "high" : "standard";
    } catch {
      return "standard";
    }
  });
  const [eraseMargin, setEraseMargin] = useState<"standard" | "wide">(() => {
    try {
      return localStorage.getItem("poliglota:eraseMargin") === "wide" ? "wide" : "standard";
    } catch {
      return "standard";
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("poliglota:exportQuality", exportQuality);
    } catch {
      // Ignore storage errors
    }
  }, [exportQuality]);

  useEffect(() => {
    try {
      localStorage.setItem("poliglota:eraseMargin", eraseMargin);
    } catch {
      // Ignore storage errors
    }
  }, [eraseMargin]);

  // Cleanup active document sources and OCR workers on unmount
  useEffect(() => {
    const map = sourcesRef.current;
    return () => {
      pauseRequestedRef.current = true;
      abortControllerRef.current?.abort();
      terminateOcrWorkers().catch(() => {});
      map.forEach((src) => src.cleanup());
      map.clear();
    };
  }, []);

  const mangaBatchRef = useRef(mangaBatchPages);
  mangaBatchRef.current = mangaBatchPages;
  useEffect(
    () => () => {
      for (const page of mangaBatchRef.current) URL.revokeObjectURL(page.previewUrl);
    },
    []
  );

  // Sync confirmation language selector when awaiting confirmation
  useEffect(() => {
    const code = activeProject?.pendingLanguageCheck?.detected.code;
    if (code && TARGET_LANGUAGES.some((l) => l.code === code)) {
      setConfirmLangChoice(code as Exclude<LanguageCode, "auto">);
    }
  }, [activeProject?.pendingLanguageCheck?.detected.code]);

  // Handle jump from Word Bank
  useEffect(() => {
    if (highlightLocation && activeProject?.id === highlightLocation.projectId) {
      setSelectedPageNum(highlightLocation.pageNumber);
      setComposerOpen(false);
    }
  }, [highlightLocation, activeProject?.id]);

  useEffect(() => {
    setImageViewMode("side_by_side");
    setEditingSegmentId(null);
    setEditingSegmentText("");
  }, [selectedPageNum, activeProjectId]);

  // Keep selected page valid when switching projects
  useEffect(() => {
    if (activeProject) {
      setComposerOpen(false);
      const firstDone = activeProject.pages.find((p) => p.status === "done")?.pageNumber ?? 1;
      setSelectedPageNum((prev) =>
        prev >= 1 && prev <= activeProject.totalPages ? prev : firstDone
      );
    }
  }, [activeProject?.id]);

  const runCadencedAutoTranslation = async (
    initialProject: TranslationProject,
    source?: LoadedDocumentSource,
    overrideRange?: { startPage: number; endPage: number }
  ) => {
    if (runningProjectId) return;

    pauseRequestedRef.current = false;
    setAutoRunError(null);
    setExportPartial(true);
    setRunningProjectId(initialProject.id);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let working: TranslationProject = {
      ...initialProject,
      status: "running",
      pendingLanguageCheck: undefined,
      errorMessage: undefined,
      updatedAt: Date.now(),
    };

    const rangeStart = overrideRange ? overrideRange.startPage : working.startPage;
    const rangeEnd = overrideRange ? overrideRange.endPage : working.endPage;
    const rangeTotalPages = Math.max(1, rangeEnd - rangeStart + 1);
    const delayMs = CADENCE_DELAY_MS[working.cadence] ?? 260;

    void startBackgroundKeepAlive(
      `Traduzindo: ${working.title}`,
      `Iniciando página ${rangeStart} de ${rangeEnd}...`
    );

    try {
      await onSaveProject(working);

      for (let pageNumber = rangeStart; pageNumber <= rangeEnd; pageNumber++) {
        if (pauseRequestedRef.current || controller.signal.aborted) {
          working = {
            ...working,
            status: "paused",
            updatedAt: Date.now(),
          };
          await onSaveProject(working);
          return;
        }

        const existingPage = working.pages[pageNumber - 1];
        if (existingPage.illustrationOnly) {
          if (existingPage.status !== "done") {
            const pagesCopy = [...working.pages];
            pagesCopy[pageNumber - 1] = {
              ...existingPage,
              status: "done",
              errorMessage: undefined,
            };
            working = {
              ...working,
              pages: pagesCopy,
              processedPages: pagesCopy.filter((p) => p.status === "done").length,
              updatedAt: Date.now(),
            };
            await onSaveProject(working);
          }
          continue;
        }

        const hasTranslatedSegments =
          existingPage.status === "done" &&
          existingPage.segments.length > 0 &&
          existingPage.segments.some((s) => Boolean(getDisplayTranslation(s).trim()));

        if (hasTranslatedSegments) {
          continue;
        }

        const stepNum = pageNumber - rangeStart + 1;
        void updateBackgroundKeepAlive(
          `Traduzindo: ${working.title}`,
          `Página ${pageNumber} (${stepNum}/${rangeTotalPages})`
        );
        const effectiveSourceLang = (working.confirmedSourceLanguage ||
          working.sourceLanguage ||
          "auto") as LanguageCode;

        let chunks: ParagraphChunk[] = [];
        let previewDataUrl = existingPage.imageDataUrl;
        let extractionMode = existingPage.extractionMode;

        // If page already has original text segments (e.g., previously imported manually), translate them directly
        const existingWithText = existingPage.segments.filter((s) => s.originalText.trim().length > 0);
        if (existingPage.status === "done" && existingWithText.length > 0) {
          chunks = existingWithText.map((s) => ({
            paragraphIndex: s.paragraphIndex,
            lineRange: s.lineRange,
            text: s.originalText,
            box2d: s.box2d,
            regionType: s.regionType,
            readingOrder: s.readingOrder,
          }));
        } else {
          if (!source) {
            throw new Error(
              `Reanexe o arquivo original (${working.fileName}) para processar a página ${pageNumber}.`
            );
          }

          setAutoProgressNote(
            `Página ${pageNumber} (${stepNum}/${rangeTotalPages}) — Extraindo texto e coordenadas...`
          );

          const payload = await extractSinglePagePayload(
            source,
            pageNumber,
            working.kind === "pdf_scan",
            { includePdfPreview: source.totalPages <= 35 }
          );

          extractionMode = payload.mode;
          previewDataUrl = payload.previewDataUrl ?? previewDataUrl;

          if (payload.mode === "text") {
            chunks = payload.paragraphs ?? [];
          } else if (payload.previewDataUrl) {
            setAutoProgressNote(
              `Página ${pageNumber} (${stepNum}/${rangeTotalPages}) — Executando OCR local (sem IA)...`
            );
            const ocrResult = await runLocalOcrOnImage(payload.previewDataUrl, {
              sourceLanguage: effectiveSourceLang,
              isManga: working.kind === "manga_image",
              readingDirection: working.readingDirection,
            });
            chunks = ocrResult.chunks;
          }
        }

        if (pauseRequestedRef.current || controller.signal.aborted) {
          working = { ...working, status: "paused", updatedAt: Date.now() };
          await onSaveProject(working);
          return;
        }

        let updatedPage: TranslatedPage;

        if (chunks.length === 0) {
          updatedPage = {
            ...existingPage,
            status: "done",
            extractionMode,
            imageDataUrl: previewDataUrl,
            segments: [],
            errorMessage: undefined,
          };
        } else {
          setAutoProgressNote(
            `Página ${pageNumber} (${stepNum}/${rangeTotalPages}) — Traduzindo ${chunks.length} trecho(s) automaticamente...`
          );

          const mtResponse = await translateTextsWithoutAi({
            texts: chunks.map((c) => c.text),
            sourceLanguage: effectiveSourceLang,
            targetLanguage: working.targetLanguage,
            wordBank: wordBankRef.current,
            signal: controller.signal,
          });

          const segments = buildSegmentsFromChunks(
            working.id,
            pageNumber,
            chunks,
            mtResponse.translations,
            working.targetLanguage,
            wordBankRef.current,
            mtResponse.detectedLanguage.code || effectiveSourceLang
          );

          updatedPage = {
            ...existingPage,
            status: "done",
            extractionMode,
            imageDataUrl: previewDataUrl,
            detectedLanguage: mtResponse.detectedLanguage,
            segments,
            errorMessage: undefined,
          };

          const pagesCopy = [...working.pages];
          pagesCopy[pageNumber - 1] = updatedPage;

          const shouldAskLangConfirmation =
            !working.confirmedSourceLanguage &&
            working.sourceLanguage === "auto" &&
            mtResponse.detectedLanguage.needsConfirmation &&
            pageNumber < rangeEnd;

          working = {
            ...working,
            pages: pagesCopy,
            processedPages: pagesCopy.filter((p) => p.status === "done").length,
            status: shouldAskLangConfirmation ? "awaiting_language" : "running",
            pendingLanguageCheck: shouldAskLangConfirmation
              ? { pageNumber, detected: mtResponse.detectedLanguage }
              : undefined,
            updatedAt: Date.now(),
          };

          await onSaveProject(working);
          setSelectedPageNum(pageNumber);

          if (shouldAskLangConfirmation) {
            return;
          }

          if (pageNumber < rangeEnd && delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          continue;
        }

        const pagesCopy = [...working.pages];
        pagesCopy[pageNumber - 1] = updatedPage;
        working = {
          ...working,
          pages: pagesCopy,
          processedPages: pagesCopy.filter((p) => p.status === "done").length,
          updatedAt: Date.now(),
        };

        await onSaveProject(working);
        setSelectedPageNum(pageNumber);

        if (pageNumber < rangeEnd && delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }

      const hasPendingInFullRange = working.pages.some(
        (p) =>
          p.pageNumber >= working.startPage &&
          p.pageNumber <= working.endPage &&
          !p.illustrationOnly &&
          p.status !== "done"
      );

      working = {
        ...working,
        status: hasPendingInFullRange ? "paused" : "completed",
        pendingLanguageCheck: undefined,
        errorMessage: undefined,
        updatedAt: Date.now(),
      };
      await onSaveProject(working);
    } catch (err) {
      if (controller.signal.aborted || pauseRequestedRef.current) {
        working = { ...working, status: "paused", updatedAt: Date.now() };
        await onSaveProject(working);
      } else {
        const message =
          err instanceof Error ? err.message : "Erro ao executar a tradução automática.";
        setAutoRunError(message);
        working = {
          ...working,
          status: "error",
          errorMessage: message,
          updatedAt: Date.now(),
        };
        await onSaveProject(working);
      }
    } finally {
      void stopBackgroundKeepAlive();
      abortControllerRef.current = null;
      setRunningProjectId(null);
      setAutoProgressNote(null);
    }
  };

  const handlePauseAutoTranslation = () => {
    pauseRequestedRef.current = true;
    abortControllerRef.current?.abort();
  };

  const handleConfirmLanguageAndResume = async (chosenCode: Exclude<LanguageCode, "auto">) => {
    if (!activeProject) return;
    const updated: TranslationProject = {
      ...activeProject,
      confirmedSourceLanguage: chosenCode,
      pendingLanguageCheck: undefined,
      status: "paused",
      pages: activeProject.pages.map((p) =>
        p.pageNumber === activeProject.pendingLanguageCheck?.pageNumber
          ? { ...p, languageConfirmedByUser: true }
          : p
      ),
      updatedAt: Date.now(),
    };
    if (await onSaveProject(updated)) {
      const source = sourcesRef.current.get(activeProject.id);
      void runCadencedAutoTranslation(updated, source);
    }
  };

  const startImportWorkflow = async (mode: "auto" | "manual") => {
    setComposerError(null);
    setAutoRunError(null);
    setLoadingFile(true);

    try {
      let source: LoadedDocumentSource;
      let readingDir: MangaReadingDirection | undefined;

      if (inputTab === "manga_batch") {
        if (mangaBatchPages.length === 0) {
          throw new Error("Adicione pelo menos uma imagem de página para a tarefa de mangá.");
        }
        source = await loadFilesAsDocumentSource(
          mangaBatchPages.map((p) => p.file),
          true,
          mangaTaskTitle
        );
        readingDir = mangaReadingDirection;
      } else if (inputTab === "file") {
        if (pendingFiles.length === 0) {
          throw new Error("Selecione um arquivo PDF, Word (.docx), texto ou imagens de mangá.");
        }
        source = await loadFilesAsDocumentSource(pendingFiles, treatPdfAsImages);
        if (source.kind === "manga_image") {
          readingDir = mangaReadingDirection;
        }
      } else {
        source = loadRawTextAsDocumentSource(pastedText, pastedTitle);
      }

      const projectId = `proj-${crypto.randomUUID()}`;

      const safeStart = Math.max(1, Math.min(Math.trunc(pageRangeStart) || 1, source.totalPages));
      const safeEnd =
        pageRangeEnd === ""
          ? source.totalPages
          : Math.max(safeStart, Math.min(Math.trunc(pageRangeEnd), source.totalPages));

      const skipSet =
        inputTab === "file" ? parsePageRanges(skipPagesInput, source.totalPages) : new Set<number>();

      const emptyPages: TranslatedPage[] = Array.from({ length: source.totalPages }, (_, i) => {
        const pageNum = i + 1;
        const isIllustration =
          inputTab === "manga_batch"
            ? Boolean(mangaBatchPages[i]?.illustrationOnly)
            : skipSet.has(pageNum);
        return {
          pageNumber: pageNum,
          sourceFileName: source.imageFiles?.[i]?.name,
          status: isIllustration ? "done" : "pending",
          illustrationOnly: isIllustration || undefined,
          extractionMode:
            source.kind === "pdf_scan" || source.kind === "manga_image" ? "ocr_vision" : "text",
          segments: [],
        };
      });

      const newProject: TranslationProject = {
        id: projectId,
        title: source.title,
        fileName: source.fileName,
        fileSizeBytes: source.fileSizeBytes,
        kind: source.kind,
        readingDirection: readingDir,
        totalPages: source.totalPages,
        processedPages: 0,
        sourceLanguage: sourceLang,
        confirmedSourceLanguage: sourceLang !== "auto" ? sourceLang : undefined,
        targetLanguage: targetLang,
        cadence,
        startPage: safeStart,
        endPage: safeEnd,
        status: mode === "auto" ? "running" : "idle",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pages: emptyPages,
      };

      if (mode === "manual") {
        try {
          if (!(await onSaveProject(await prepareProjectPagesManual(newProject, source)))) {
            source.cleanup();
            return;
          }
          sourcesRef.current.set(projectId, source);
        } catch (err) {
          source.cleanup();
          throw err;
        }
      } else {
        try {
          if (!(await onSaveProject(newProject))) {
            source.cleanup();
            return;
          }
          sourcesRef.current.set(projectId, source);
        } catch (err) {
          source.cleanup();
          throw err;
        }
      }

      onSelectProject(projectId);
      setSelectedPageNum(safeStart);
      setComposerOpen(false);
      setPendingFiles([]);
      mangaBatchPages.forEach((p) => URL.revokeObjectURL(p.previewUrl));
      setMangaBatchPages([]);
      setMangaTaskTitle("");
      setPastedText("");
      setPastedTitle("");
      setSkipPagesInput("");

      if (mode === "auto") {
        setLoadingFile(false);
        void runCadencedAutoTranslation(newProject, source);
        return;
      }
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : "Não foi possível preparar o arquivo.");
    } finally {
      setLoadingFile(false);
    }
  };

  const handleImportDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    await startImportWorkflow("auto");
  };

  const handleLoadSampleManga = async () => {
    const file = await createSampleJapaneseMangaFile();
    const renamed = new File([file], "manga_pagina_01.png", { type: "image/png" });
    setInputTab("manga_batch");
    setMangaTaskTitle((prev) => prev || "Mangá de Exemplo (Japonês)");
    setMangaReadingDirection("rtl_manga");
    setMangaBatchPages((prev) => [
      ...prev,
      {
        id: `sample-${Date.now()}`,
        file: renamed,
        previewUrl: URL.createObjectURL(renamed),
      },
    ]);
    setSourceLang("ja");
    setTargetLang("pt");
  };

  const handleReattachFileForProject = async (files: File[]) => {
    if (!activeProject || !files.length || reattaching) return;
    setReattaching(true);
    setReattachError(null);
    try {
      const paths = activeProject.pages.map((page) => page.sourceFileName);
      let orderedFiles = files;
      if (activeProject.kind === "manga_image" && paths.every(Boolean)) {
        const byName = new Map(files.map((file) => [file.name, file]));
        if (
          byName.size !== files.length ||
          paths.length !== files.length ||
          new Set(paths).size !== files.length ||
          paths.some((name) => !byName.has(name!))
        ) {
          throw new Error("Selecione as imagens originais com os mesmos nomes e sem duplicatas.");
        }
        orderedFiles = paths.map((name) => byName.get(name!)!);
      }

      const source = await loadFilesAsDocumentSource(
        orderedFiles,
        activeProject.kind === "pdf_scan"
      );
      try {
        if (
          source.kind !== activeProject.kind ||
          source.totalPages !== activeProject.totalPages ||
          source.fileSizeBytes !== activeProject.fileSizeBytes ||
          (source.kind !== "manga_image" && source.fileName !== activeProject.fileName)
        ) {
          throw new Error("O arquivo selecionado não corresponde aos dados do original.");
        }

        // Restore missing preview images for completed pages without losing translations
        const pages = [...activeProject.pages];
        let changed = false;
        for (let i = 0; i < pages.length; i++) {
          const pg = pages[i];
          if (
            pg.status === "done" &&
            !pg.imageDataUrl &&
            (pg.extractionMode === "ocr_vision" || (source.pdfDoc && source.totalPages <= 35))
          ) {
            const payload = await extractSinglePagePayload(
              source,
              pg.pageNumber,
              pg.extractionMode === "ocr_vision",
              { includePdfPreview: true }
            );
            if (payload.previewDataUrl) {
              pages[i] = { ...pg, imageDataUrl: payload.previewDataUrl };
              changed = true;
            }
          }
        }

        if (changed) {
          const updated = { ...activeProject, pages, updatedAt: Date.now() };
          if (!(await onSaveProject(updated))) {
            source.cleanup();
            return;
          }
        }

        sourcesRef.current.get(activeProject.id)?.cleanup();
        sourcesRef.current.set(activeProject.id, source);
      } catch (error) {
        source.cleanup();
        throw error;
      }
    } catch (error) {
      setReattachError(error instanceof Error ? error.message : "Erro ao reanexar arquivo.");
    } finally {
      setReattaching(false);
    }
  };

  const handleExportTranslation = async (
    format: "docx" | "pdf" | "zip" | "txt" | "md" | "json"
  ) => {
    if (!activeProject) return;
    setExportError(null);
    setExportSuccess(null);
    const isVisualFormat = format === "pdf" || format === "zip";
    const donePages = activeProject.pages
      .filter((page) => page.status === "done")
      .map((page) => {
        if (page.illustrationOnly) {
          return isVisualFormat ? { ...page, segments: [] } : null;
        }
        const filtered = page.segments.filter(isExportable);
        if (filtered.length === 0) return null;
        return { ...page, segments: filtered };
      })
      .filter((page): page is TranslatedPage => page !== null);
    const exportProject = { ...activeProject, pages: donePages };
    if (donePages.length === 0) return;

    if (format === "docx") {
      setExportStatus("Gerando documento Word (.docx)...");
      try {
        const res = await exportTranslatedDocx(exportProject);
        if (res.savedToDownloads) {
          setExportSuccess(`Salvo em ${res.location || `Downloads/${res.filename}`}`);
        }
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Erro ao gerar Word (.docx).");
      } finally {
        setExportStatus(null);
      }
      return;
    }

    if (format === "pdf") {
      setExportStatus("Montando PDF traduzido (preservando diagramação e imagens)...");
      void startBackgroundKeepAlive(
        `Gerando PDF: ${exportProject.title}`,
        "Preparando páginas traduzidas..."
      );
      try {
        const source = sourcesRef.current.get(activeProject.id);
        const res = await exportTranslatedPdf(
          exportProject,
          source,
          (cur, tot) => {
            const status = `Montando PDF traduzido: página ${cur} de ${tot}...`;
            setExportStatus(status);
            void updateBackgroundKeepAlive(
              `Gerando PDF: ${exportProject.title}`,
              `Página ${cur} de ${tot}`
            );
          },
          (msg) => {
            setExportStatus(msg);
            void updateBackgroundKeepAlive(`Gerando PDF: ${exportProject.title}`, msg);
          },
          { qualityMode: exportQuality, eraseMargin }
        );
        if (res.savedToDownloads) {
          setExportSuccess(`Salvo em ${res.location || `Downloads/${res.filename}`}`);
        }
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Erro ao gerar PDF traduzido.");
      } finally {
        void stopBackgroundKeepAlive();
        setExportStatus(null);
      }
      return;
    }

    if (format === "zip") {
      setExportStatus("Montando pasta de imagens (.zip)...");
      void startBackgroundKeepAlive(
        `Gerando ZIP: ${exportProject.title}`,
        "Preparando imagens traduzidas..."
      );
      try {
        const source = sourcesRef.current.get(activeProject.id);
        const res = await exportTranslatedImagesZip(
          exportProject,
          source,
          (cur, tot) => {
            const status = `Montando pasta de imagens: página ${cur} de ${tot}...`;
            setExportStatus(status);
            void updateBackgroundKeepAlive(
              `Gerando ZIP: ${exportProject.title}`,
              `Página ${cur} de ${tot}`
            );
          },
          (msg) => {
            setExportStatus(msg);
            void updateBackgroundKeepAlive(`Gerando ZIP: ${exportProject.title}`, msg);
          },
          { qualityMode: exportQuality, eraseMargin }
        );
        if (res.savedToDownloads) {
          setExportSuccess(`Salvo em ${res.location || `Downloads/${res.filename}`}`);
        }
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Erro ao gerar pasta ZIP.");
      } finally {
        void stopBackgroundKeepAlive();
        setExportStatus(null);
      }
      return;
    }

    let content = "";
    let mime = "text/plain;charset=utf-8";

    if (format === "json") {
      content = JSON.stringify(
        {
          title: activeProject.title,
          sourceLanguage: activeProject.confirmedSourceLanguage || activeProject.sourceLanguage,
          targetLanguage: activeProject.targetLanguage,
          pages: donePages.map((p) => ({
            pageNumber: p.pageNumber,
            extractionMode: p.extractionMode,
            segments: p.segments.map((segment) => ({
              ...segment,
              translatedText: getDisplayTranslation(segment),
            })),
          })),
        },
        null,
        2
      );
      mime = "application/json;charset=utf-8";
    } else if (format === "md") {
      content = `# ${activeProject.title}\n\n`;
      for (const p of donePages) {
        content += `## Página ${p.pageNumber}\n\n`;
        for (const s of p.segments) {
          content += `**[Parág. ${s.paragraphIndex} · Linhas ${s.lineRange}]**\n${getDisplayTranslation(
            s
          )}\n\n`;
        }
      }
      mime = "text/markdown;charset=utf-8";
    } else {
      for (const p of donePages) {
        content += `=== PÁGINA ${p.pageNumber} ===\n\n`;
        for (const s of p.segments) {
          content += `[Parág. ${s.paragraphIndex} · Linhas ${s.lineRange}]\n${getDisplayTranslation(
            s
          )}\n\n`;
        }
      }
    }

    const blob = new Blob([content], { type: mime });
    try {
      const res = await downloadFile(blob, `${activeProject.title}-traduzido.${format}`);
      if (res.savedToDownloads) {
        setExportSuccess(`Salvo em ${res.location || `Downloads/${res.filename}`}`);
      }
    } catch {
      setExportError("Falha ao exportar a tradução.");
    }
  };

  const handleDownloadTranslatedMangaPage = async (page: TranslatedPage) => {
    if (!page.imageDataUrl) return;
    setIsExportingImage(true);
    setExportSuccess(null);
    try {
      const pngUrl = await renderTranslatedImageOverlay(page.imageDataUrl, page.segments);
      const response = await fetch(pngUrl);
      const res = await downloadFile(
        await response.blob(),
        `${activeProject?.title || "pagina"}-pag-${page.pageNumber}-traduzida.png`
      );
      if (res.savedToDownloads) {
        setExportSuccess(`Salvo em ${res.location || `Downloads/${res.filename}`}`);
      }
    } catch {
      setExportError("Falha ao exportar a imagem.");
    } finally {
      setIsExportingImage(false);
    }
  };

  const handleToggleIllustrationOnly = async (page: TranslatedPage) => {
    if (!activeProject || isRunningThisProject) return;
    const nextValue = !page.illustrationOnly;
    let previewUrl = page.imageDataUrl;
    if (nextValue && !previewUrl) {
      const source = sourcesRef.current.get(activeProject.id);
      if (source) {
        try {
          const payload = await extractSinglePagePayload(
            source,
            page.pageNumber,
            page.extractionMode === "ocr_vision",
            { includePdfPreview: true }
          );
          previewUrl = payload.previewDataUrl;
        } catch {
          // Keep going without preview; export will still fetch raw original page
        }
      }
    }

    const pages = activeProject.pages.map((p) => {
      if (p.pageNumber !== page.pageNumber) return p;
      return {
        ...p,
        illustrationOnly: nextValue || undefined,
        imageDataUrl: previewUrl ?? p.imageDataUrl,
        status: nextValue
          ? ("done" as const)
          : p.segments.length > 0
          ? ("done" as const)
          : ("pending" as const),
        errorMessage: undefined,
      };
    });

    const updated: TranslationProject = {
      ...activeProject,
      pages,
      processedPages: pages.filter((p) => p.status === "done").length,
      updatedAt: Date.now(),
    };
    if (await onSaveProject(updated)) {
      setEditingSegmentId(null);
      setImageViewMode("side_by_side");
    }
  };

  const handleRetranslatePage = async (page: TranslatedPage) => {
    if (!activeProject || isRunningThisProject || page.illustrationOnly) return;
    const source = sourcesRef.current.get(activeProject.id);
    if (!source) {
      setAutoRunError(
        `Reanexe o arquivo original (${activeProject.fileName}) para retraduzir a página ${page.pageNumber} com o novo layout de colunas.`
      );
      return;
    }

    const pages = activeProject.pages.map((p) =>
      p.pageNumber === page.pageNumber
        ? { ...p, status: "pending" as const, segments: [], errorMessage: undefined }
        : p
    );
    const resetProject: TranslationProject = {
      ...activeProject,
      pages,
      processedPages: pages.filter((p) => p.status === "done").length,
      updatedAt: Date.now(),
    };
    setEditingSegmentId(null);
    await runCadencedAutoTranslation(resetProject, source, {
      startPage: page.pageNumber,
      endPage: page.pageNumber,
    });
  };

  const draftKey = (segmentId: string) => `poliglota:rascunho:${activeProject?.id}:${segmentId}`;

  const handleOpenInlineEdit = (segment: TranslatedSegment) => {
    setEditingSegmentId(segment.id);
    try {
      setEditingSegmentText(localStorage.getItem(draftKey(segment.id)) ?? getDisplayTranslation(segment));
    } catch {
      setEditingSegmentText(getDisplayTranslation(segment));
    }
  };

  const handleSaveInlineEdit = async (
    segment: TranslatedSegment,
    value: string,
    approve: boolean
  ) => {
    if (!activeProject || savingEdit) return;
    setSavingEdit(true);
    try {
      const nextStatus = approve
        ? "approved"
        : segment.reviewStatus === "approved"
        ? "approved"
        : segment.reviewStatus || "unreviewed";
      const updated = updateSegmentReview(activeProject, segment.id, segment.pageNumber, {
        reviewStatus: nextStatus,
        editedTranslation: value,
      });
      if (await onSaveProject(updated)) {
        try {
          const savedDraft = localStorage.getItem(draftKey(segment.id));
          if (savedDraft !== null && (savedDraft === value || savedDraft.trim() === value.trim())) {
            localStorage.removeItem(draftKey(segment.id));
          }
        } catch {
          // Ignore storage cleanup errors
        }
        setEditingSegmentId(null);
        setEditingSegmentText("");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleApproveCurrentPage = async (page: TranslatedPage) => {
    if (!activeProject || savingEdit) return;
    const now = Date.now();
    const pages = activeProject.pages.map((p) => {
      if (p.pageNumber !== page.pageNumber) return p;
      return {
        ...p,
        segments: p.segments.map((seg) =>
          getDisplayTranslation(seg).trim() && seg.reviewStatus !== "approved"
            ? { ...seg, reviewStatus: "approved" as const, reviewedAt: now }
            : seg
        ),
      };
    });
    setSavingEdit(true);
    try {
      await onSaveProject({ ...activeProject, pages, updatedAt: now });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRestoreOriginalTranslation = async (segment: TranslatedSegment) => {
    if (!activeProject || savingEdit) return;
    setSavingEdit(true);
    try {
      const pages = activeProject.pages.map((page) => {
        if (page.pageNumber !== segment.pageNumber) return page;
        return {
          ...page,
          segments: page.segments.map((seg) =>
            seg.id === segment.id ? { ...seg, editedTranslation: undefined } : seg
          ),
        };
      });
      if (await onSaveProject({ ...activeProject, pages, updatedAt: Date.now() })) {
        setEditingSegmentId(null);
        setEditingSegmentText("");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const currentPage = useMemo(() => {
    if (!activeProject) return null;
    return activeProject.pages.find((p) => p.pageNumber === selectedPageNum) || null;
  }, [activeProject, selectedPageNum]);

  const isRunningThisProject = Boolean(activeProject && runningProjectId === activeProject.id);
  const hasSourceAttached = activeProject ? sourcesRef.current.has(activeProject.id) : false;
  const rangeTotal = activeProject
    ? Math.max(1, activeProject.endPage - activeProject.startPage + 1)
    : 1;
  const rangeDone = activeProject
    ? activeProject.pages.filter(
        (p) =>
          p.pageNumber >= activeProject.startPage &&
          p.pageNumber <= activeProject.endPage &&
          p.status === "done"
      ).length
    : 0;
  const rangeTranslatedPages = activeProject
    ? activeProject.pages.filter(
        (p) =>
          p.pageNumber >= activeProject.startPage &&
          p.pageNumber <= activeProject.endPage &&
          p.status === "done" &&
          (p.illustrationOnly ||
            p.segments.length === 0 ||
            p.segments.some((s) => Boolean(getDisplayTranslation(s).trim())))
      ).length
    : 0;
  const illustrationOnlyCount =
    activeProject?.pages.filter((p) => Boolean(p.illustrationOnly)).length ?? 0;
  const hasUntranslatedPagesInRange = activeProject
    ? activeProject.pages.some(
        (p) =>
          p.pageNumber >= activeProject.startPage &&
          p.pageNumber <= activeProject.endPage &&
          !p.illustrationOnly &&
          (p.status !== "done" ||
            (p.segments.length > 0 &&
              p.segments.every((s) => !getDisplayTranslation(s).trim())))
      )
    : false;

  const translatedPages =
    activeProject?.pages.filter(
      (page) =>
        page.status === "done" &&
        !page.illustrationOnly &&
        page.segments.some((segment) => getDisplayTranslation(segment).trim())
    ) ?? [];
  const segmentCount =
    activeProject?.pages.reduce(
      (total, page) => (page.illustrationOnly ? total : total + page.segments.length),
      0
    ) ?? 0;
  const translatedSegmentCount = translatedPages.reduce(
    (total, page) =>
      total + page.segments.filter((segment) => getDisplayTranslation(segment).trim()).length,
    0
  );
  const approvedCount = translatedPages.reduce(
    (total, page) =>
      total +
      page.segments.filter(
        (segment) => segment.reviewStatus === "approved" && getDisplayTranslation(segment).trim()
      ).length,
    0
  );
  const isExportable = (segment: TranslatedSegment) =>
    Boolean(getDisplayTranslation(segment).trim()) &&
    (exportPartial || segment.reviewStatus === "approved");
  const hasExportableSegments = translatedPages.some((page) => page.segments.some(isExportable));
  const exportDisabled =
    Boolean(exportStatus) || isRunningThisProject || !hasExportableSegments;
  const visualExportDisabled =
    Boolean(exportStatus) ||
    isRunningThisProject ||
    (!hasExportableSegments && illustrationOnlyCount === 0);
  const missingOriginalVisual = activeProject?.pages.some(
    (page) =>
      page.status === "done" &&
      (page.extractionMode === "ocr_vision" ||
        activeProject.kind === "pdf_auto" ||
        activeProject.kind === "pdf_scan") &&
      !page.imageDataUrl
  );
  const hasImageOverlay =
    !currentPage?.illustrationOnly &&
    currentPage?.segments.some((segment) => Boolean(segment.box2d));
  const progressPercent = Math.round((rangeTranslatedPages / rangeTotal) * 100);

  return (
    <div className="space-y-6">
      {/* Top workspace header */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            {composerOpen || !activeProject
              ? "Nova Tradução de Documento ou Mangá"
              : activeProject.title}
          </h2>
          {!composerOpen && activeProject ? (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>{activeProject.fileName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatFileSize(activeProject.fileSizeBytes)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{activeProject.totalPages} pág.</span>
              <span aria-hidden="true">·</span>
              <span>
                {getLanguageLabel(
                  activeProject.confirmedSourceLanguage || activeProject.sourceLanguage
                )}{" "}
                → {getLanguageLabel(activeProject.targetLanguage)}
              </span>
            </div>
          ) : (
            <p className="mt-1 text-sm text-slate-600">
              Envie PDFs escritos, PDFs com OCR ou escaneados, Word (.docx), texto corrido ou mangás. A tradução é feita automaticamente sem IA, preservando a diagramação e imagens originais no PDF traduzido.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeProject && !composerOpen && activeProject.processedPages > 0 && (
            <button
              type="button"
              onClick={onOpenReview}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <ClipboardCheck className="h-4 w-4 text-indigo-600" />
              <span>Revisar tradução</span>
            </button>
          )}
          {activeProject && !composerOpen && (
            <button
              type="button"
              onClick={() => setComposerOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>Novo arquivo</span>
            </button>
          )}
          {composerOpen && activeProject && (
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Voltar ao documento atual
            </button>
          )}
        </div>
      </div>

      {/* Composer / Import Form */}
      {(composerOpen || !activeProject) && (
        <form
          onSubmit={handleImportDocument}
          className="min-w-0 space-y-6 rounded-xl border border-slate-200 bg-white p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setInputTab("file")}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  inputTab === "file"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Documento (PDF / Word / Texto)
              </button>
              <button
                type="button"
                onClick={() => setInputTab("manga_batch")}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  inputTab === "manga_batch"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Lote de Mangá ({mangaBatchPages.length} pág.)
              </button>
              <button
                type="button"
                onClick={() => setInputTab("text")}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  inputTab === "text"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Colar texto corrido
              </button>
            </div>

            <button
              type="button"
              onClick={handleLoadSampleManga}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
              <span>Testar com página de mangá (Japonês)</span>
            </button>
          </div>

          {inputTab === "file" ? (
            <div className="space-y-3">
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-9 text-center transition-colors hover:border-indigo-500 hover:bg-indigo-50/30">
                <Upload className="h-7 w-7 text-slate-400" />
                <span className="mt-3 text-sm font-medium text-slate-900">
                  {pendingFiles.length > 0
                    ? `${pendingFiles[0].name} (${formatFileSize(pendingFiles[0].size)})`
                    : "Clique para selecionar ou arraste seu arquivo aqui"}
                </span>
                <span className="mt-1 text-xs text-slate-500">
                  PDF com texto/OCR, PDF escaneado como imagem, Word (.docx) ou .txt. Ao exportar o PDF, a diagramação e imagens originais são mantidas.
                </span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.docx,.txt,.md,image/*"
                  className="hidden"
                  onChange={(e) => {
                    const list = Array.from(e.target.files || []);
                    if (list.length === 0) return;
                    if (list.every(isSupportedImageFile)) {
                      const sorted = sortImageFilesNaturally(list);
                      setMangaBatchPages((prev) => [
                        ...prev,
                        ...sorted.map((file, idx) => ({
                          id: `mimg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
                          file,
                          previewUrl: URL.createObjectURL(file),
                        })),
                      ]);
                      if (!mangaTaskTitle.trim()) {
                        const base = sorted[0].name.replace(/\.[^.]+$/, "");
                        setMangaTaskTitle(
                          sorted.length > 1 ? `Mangá — ${base} (${sorted.length} pág.)` : base
                        );
                      }
                      setInputTab("manga_batch");
                    } else {
                      setPendingFiles(list);
                    }
                    e.target.value = "";
                  }}
                />
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={treatPdfAsImages}
                  onChange={(e) => setTreatPdfAsImages(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                />
                <span>
                  Forçar OCR local em todas as páginas do PDF (use quando o PDF estiver escaneado ou com camada OCR quebrada)
                </span>
              </label>
            </div>
          ) : inputTab === "manga_batch" ? (
            <MangaBatchImporter
              taskTitle={mangaTaskTitle}
              onTaskTitleChange={setMangaTaskTitle}
              readingDirection={mangaReadingDirection}
              onReadingDirectionChange={setMangaReadingDirection}
              pages={mangaBatchPages}
              onPagesChange={setMangaBatchPages}
            />
          ) : (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Título do texto (opcional)
                </label>
                <input
                  type="text"
                  value={pastedTitle}
                  onChange={(e) => setPastedTitle(e.target.value)}
                  placeholder="Ex: Capítulo 1 — Artigo Técnico"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Texto para traduzir
                </label>
                <textarea
                  rows={7}
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder="Cole aqui o texto em qualquer idioma. Textos longos são divididos automaticamente em blocos cadenciados com numeração de página, parágrafo e linha..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm leading-relaxed focus:border-indigo-600 focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* Import settings */}
          <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Idioma de origem
              </label>
              <select
                value={sourceLang}
                onChange={(e) => setSourceLang(e.target.value as LanguageCode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              >
                {SOURCE_LANGUAGE_OPTIONS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-400">
                Para scans em Japonês, Chinês, Coreano ou Russo, selecione o idioma acima para OCR mais preciso.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Traduzir para
              </label>
              <select
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value as Exclude<LanguageCode, "auto">)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-indigo-600 focus:outline-none"
              >
                {TARGET_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.nativeName})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Cadência por página
              </label>
              <select
                value={cadence}
                onChange={(e) => setCadence(e.target.value as CadenceMode)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
              >
                <option value="conservative">Conservador (arquivos 100+ pág.)</option>
                <option value="balanced">Equilibrado (recomendado)</option>
                <option value="fast">Rápido (documentos curtos)</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Intervalo de páginas (opcional)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  value={pageRangeStart}
                  onChange={(e) => setPageRangeStart(Math.max(1, Number(e.target.value) || 1))}
                  className="min-w-0 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-mono tabular-nums focus:border-indigo-600 focus:outline-none"
                  aria-label="Página inicial"
                />
                <span className="text-xs text-slate-400">até</span>
                <input
                  type="number"
                  min={1}
                  value={pageRangeEnd}
                  placeholder="Fim"
                  onChange={(e) =>
                    setPageRangeEnd(e.target.value === "" ? "" : Math.max(1, Number(e.target.value)))
                  }
                  className="min-w-0 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm font-mono tabular-nums focus:border-indigo-600 focus:outline-none"
                  aria-label="Página final"
                />
              </div>
            </div>
          </div>

          {inputTab === "file" && (
            <div className="flex flex-col gap-1.5 sm:max-w-md">
              <label className="text-xs font-medium text-slate-700">
                Páginas somente desenho / sem texto (opcional)
              </label>
              <input
                type="text"
                value={skipPagesInput}
                onChange={(e) => setSkipPagesInput(e.target.value)}
                placeholder="Ex: 1, 4, 10-12"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono focus:border-indigo-600 focus:outline-none"
              />
              <span className="text-[11px] text-slate-400">
                O OCR e a tradução serão pulados nessas páginas, preservando a arte original no PDF/ZIP.
              </span>
            </div>
          )}

          {composerError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {composerError}
            </div>
          )}

          <div className="flex flex-col-reverse items-stretch justify-end gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled={loadingFile}
              onClick={() => void startImportWorkflow("manual")}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <span>Importar para tradução manual</span>
            </button>
            <button
              type="submit"
              disabled={loadingFile}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {loadingFile ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Preparando arquivo...</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  <span>Traduzir automaticamente (sem IA)</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* Active Project Workspace */}
      {activeProject && !composerOpen && (
        <div className="space-y-5">
          {/* Project summary & cadenced translation controls */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-800">
                  {rangeTranslatedPages} / {rangeTotal} páginas traduzidas · intervalo{" "}
                  {activeProject.startPage}–{activeProject.endPage}
                  {rangeDone > rangeTranslatedPages
                    ? ` (${rangeDone} extraídas)`
                    : ""}
                </p>
                {autoProgressNote && isRunningThisProject && (
                  <p className="inline-flex items-center gap-2 text-xs text-indigo-700">
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    <span>{autoProgressNote}</span>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isRunningThisProject ? (
                  <button
                    type="button"
                    onClick={handlePauseAutoTranslation}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    <span>Pausar tradução</span>
                  </button>
                ) : (
                  hasUntranslatedPagesInRange && (
                    <button
                      type="button"
                      disabled={Boolean(runningProjectId)}
                      onClick={() =>
                        void runCadencedAutoTranslation(
                          activeProject,
                          sourcesRef.current.get(activeProject.id)
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>
                        {rangeTranslatedPages > 0
                          ? "Retomar tradução automática"
                          : "Traduzir automaticamente (sem IA)"}
                      </span>
                    </button>
                  )
                )}
              </div>
            </div>

            {/* Cadenced Progress Bar */}
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-indigo-600 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
              />
            </div>

            {/* Language Confirmation Banner */}
            {activeProject.status === "awaiting_language" && activeProject.pendingLanguageCheck && (
              <div className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5 text-xs text-amber-950">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <p className="font-semibold">
                      Confirmação de idioma na Página {activeProject.pendingLanguageCheck.pageNumber}
                    </p>
                    <p className="mt-0.5 text-amber-900">
                      Idioma detectado:{" "}
                      <strong>{activeProject.pendingLanguageCheck.detected.name}</strong> (
                      {Math.round(activeProject.pendingLanguageCheck.detected.confidence * 100)}%).
                      Confirme ou ajuste o idioma de origem para continuar a tradução cadenciada.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <select
                    value={confirmLangChoice}
                    onChange={(e) =>
                      setConfirmLangChoice(e.target.value as Exclude<LanguageCode, "auto">)
                    }
                    className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                    aria-label="Confirmar idioma de origem"
                  >
                    {TARGET_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleConfirmLanguageAndResume(confirmLangChoice)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Confirmar e continuar</span>
                  </button>
                </div>
              </div>
            )}

            {/* Translated File Delivery Bar */}
            {(translatedPages.length > 0 || illustrationOnlyCount > 0) && (
              <div className="flex flex-col gap-3 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs text-slate-600">
                  {exportStatus ? (
                    <span className="inline-flex items-center gap-2 font-medium text-indigo-700">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{exportStatus}</span>
                    </span>
                  ) : (
                    <div className="space-y-0.5">
                      <span>
                        {approvedCount} de {segmentCount} trechos aprovados.
                      </span>
                      {translatedSegmentCount > approvedCount && (
                        <span className="ml-1.5 text-slate-500">
                          ({translatedSegmentCount} traduzidos no total)
                        </span>
                      )}
                      {illustrationOnlyCount > 0 && (
                        <span className="ml-1.5 text-amber-800">
                          · {illustrationOnlyCount} só desenho
                        </span>
                      )}
                      {(activeProject.kind === "pdf_auto" || activeProject.kind === "pdf_scan") && (
                        <span className="block text-[11px] text-slate-500">
                          O PDF mantém diagramação e imagens originais com texto OCR atualizado.
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 mr-1">
                    <input
                      type="checkbox"
                      checked={exportPartial}
                      onChange={(e) => setExportPartial(e.target.checked)}
                    />
                    Incluir traduções ainda não aprovadas
                  </label>
                  <select
                    value={exportQuality}
                    onChange={(e) => setExportQuality(e.target.value as "standard" | "high")}
                    aria-label="Qualidade da exportação visual"
                    title="Qualidade das imagens no PDF e ZIP"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
                  >
                    <option value="standard">Qualidade: Padrão</option>
                    <option value="high">Qualidade: Alta nitidez</option>
                  </select>
                  <select
                    value={eraseMargin}
                    onChange={(e) => setEraseMargin(e.target.value as "standard" | "wide")}
                    aria-label="Margem de limpeza do texto original"
                    title="Use Ampla para scans com sombra, halo ou moldura nas letras"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-600 focus:outline-none"
                  >
                    <option value="standard">Limpeza: Padrão</option>
                    <option value="wide">Limpeza: Ampla</option>
                  </select>
                  <button
                    type="button"
                    disabled={visualExportDisabled}
                    onClick={() => handleExportTranslation("pdf")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      activeProject.kind === "pdf_auto" || activeProject.kind === "pdf_scan"
                        ? "bg-slate-900 text-white hover:bg-slate-800"
                        : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Baixar PDF traduzido</span>
                  </button>

                  <button
                    type="button"
                    disabled={exportDisabled}
                    onClick={() => handleExportTranslation("docx")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      activeProject.kind === "docx" || activeProject.kind === "text"
                        ? "bg-slate-900 text-white hover:bg-slate-800"
                        : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span>Baixar Word (.docx)</span>
                  </button>

                  <button
                    type="button"
                    disabled={visualExportDisabled}
                    onClick={() => handleExportTranslation("zip")}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                      activeProject.kind === "manga_image"
                        ? "bg-slate-900 text-white hover:bg-slate-800"
                        : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <FolderDown className="h-3.5 w-3.5" />
                    <span>Baixar Pasta de Imagens (.zip)</span>
                  </button>

                  <button
                    type="button"
                    disabled={exportDisabled}
                    onClick={() => handleExportTranslation("txt")}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    .TXT
                  </button>
                  <button
                    type="button"
                    disabled={exportDisabled}
                    onClick={() => handleExportTranslation("md")}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    .MD
                  </button>
                  <button
                    type="button"
                    disabled={exportDisabled}
                    onClick={() => handleExportTranslation("json")}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    .JSON
                  </button>
                </div>
              </div>
            )}

            {exportSuccess && !exportStatus && (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                <span className="break-all">{exportSuccess}</span>
              </div>
            )}

            {exportError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {exportError}
              </div>
            )}

            {/* Re-attach prompt if loaded from IndexedDB across browser refresh */}
            {!hasSourceAttached &&
              (activeProject.status !== "completed" || missingOriginalVisual) && (
                <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-slate-600">
                    {activeProject.status === "completed"
                      ? `Reanexe o original (${activeProject.fileName}) para manter diagramação/imagens originais ao exportar ou visualizar.`
                      : `Para continuar traduzindo as páginas restantes, reanexe o arquivo original (${activeProject.fileName}).`}
                  </p>
                  <label className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0">
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>{reattaching ? "Recuperando imagens…" : "Reanexar arquivo(s)"}</span>
                    <input
                      type="file"
                      multiple
                      disabled={reattaching}
                      accept=".pdf,.docx,.txt,.md,image/*"
                      className="hidden"
                      onChange={(e) => {
                        const list = Array.from(e.target.files || []);
                        if (list.length > 0) handleReattachFileForProject(list);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              )}

            {/* Error Banner */}
            {(autoRunError || reattachError || activeProject.errorMessage) && (
              <div className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 sm:flex-row sm:items-center sm:justify-between">
                <span role="alert">
                  {autoRunError || reattachError || activeProject.errorMessage}
                </span>
              </div>
            )}
          </div>

          {/* Page Navigator Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedPageNum <= 1}
                onClick={() => setSelectedPageNum((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                aria-label="Página anterior"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>

              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-600">Página</span>
                <input
                  type="number"
                  min={1}
                  max={activeProject.totalPages}
                  value={selectedPageNum}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (val >= 1 && val <= activeProject.totalPages) {
                      setSelectedPageNum(val);
                    }
                  }}
                  className="w-16 rounded-md border border-slate-300 px-2 py-1 text-center font-mono tabular-nums text-sm focus:border-indigo-600 focus:outline-none"
                />
                <span className="text-slate-500 font-mono tabular-nums">
                  de {activeProject.totalPages}
                </span>
              </div>

              <button
                type="button"
                disabled={selectedPageNum >= activeProject.totalPages}
                onClick={() =>
                  setSelectedPageNum((p) => Math.min(activeProject.totalPages, p + 1))
                }
                className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                aria-label="Próxima página"
              >
                <ChevronRight className="h-4 w-4" />
              </button>

              {currentPage && (
                <span className="ml-2 text-xs text-slate-500">
                  {currentPage.sourceFileName ? `${currentPage.sourceFileName} · ` : ""}
                  {currentPage.illustrationOnly
                    ? "Somente desenho (sem tradução)"
                    : currentPage.extractionMode === "ocr_vision"
                    ? "OCR Imagem"
                    : "Texto/OCR PDF"}
                  {activeProject.kind === "manga_image" && !currentPage.illustrationOnly
                    ? ` · Ordem: ${
                        activeProject.readingDirection === "ltr_comic"
                          ? "Esquerda → Direita"
                          : "Direita → Esquerda"
                      }`
                    : ""}
                  {currentPage.detectedLanguage && !currentPage.illustrationOnly
                    ? ` · ${currentPage.detectedLanguage.name} (${Math.round(
                        currentPage.detectedLanguage.confidence * 100
                      )}%)`
                    : ""}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {currentPage &&
                !currentPage.illustrationOnly &&
                currentPage.status === "done" &&
                currentPage.segments.some(
                  (seg) => getDisplayTranslation(seg).trim() && seg.reviewStatus !== "approved"
                ) && (
                  <button
                    type="button"
                    disabled={isRunningThisProject || savingEdit}
                    onClick={() => void handleApproveCurrentPage(currentPage)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-40 whitespace-nowrap"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Aprovar página</span>
                  </button>
                )}

              {currentPage && !currentPage.illustrationOnly && currentPage.status === "done" && (
                <button
                  type="button"
                  disabled={isRunningThisProject || !hasSourceAttached}
                  title={
                    hasSourceAttached
                      ? "Reextrair colunas e retraduzir apenas esta página"
                      : "Reanexe o arquivo original para retraduzir esta página"
                  }
                  onClick={() => void handleRetranslatePage(currentPage)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Retraduzir página</span>
                </button>
              )}

              {currentPage && (
                <button
                  type="button"
                  disabled={isRunningThisProject}
                  onClick={() => void handleToggleIllustrationOnly(currentPage)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 whitespace-nowrap ${
                    currentPage.illustrationOnly
                      ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <ImageOff className="h-3.5 w-3.5" />
                  <span>
                    {currentPage.illustrationOnly ? "Somente desenho (ativado)" : "Só desenho"}
                  </span>
                </button>
              )}

              {currentPage?.imageDataUrl && !currentPage.illustrationOnly && (
                <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setImageViewMode("side_by_side")}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      imageViewMode === "side_by_side"
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600"
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>Lado a lado</span>
                  </button>
                  {hasImageOverlay && (
                    <button
                      type="button"
                      onClick={() => setImageViewMode("overlay")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                        imageViewMode === "overlay"
                          ? "bg-white text-slate-900 shadow-sm"
                          : "text-slate-600"
                      }`}
                    >
                      <ImageIcon className="h-3.5 w-3.5" />
                      <span>Layout traduzido</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setImageViewMode("text_only")}
                    className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      imageViewMode === "text_only"
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600"
                    }`}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span>Só texto</span>
                  </button>
                </div>

                {hasImageOverlay && (
                  <button
                    type="button"
                    disabled={isExportingImage || currentPage.segments.length === 0}
                    onClick={() => handleDownloadTranslatedMangaPage(currentPage)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{isExportingImage ? "Gerando..." : "Baixar página (.png)"}</span>
                  </button>
                )}
              </div>
            )}
            </div>
          </div>

          {/* Page Content Area */}
          {currentPage && (
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              {currentPage.illustrationOnly ? (
                <div className="space-y-4">
                  <div className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/70 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2.5 text-sm text-amber-950">
                      <ImageOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                      <div>
                        <p className="font-semibold">
                          Página {currentPage.pageNumber} marcada como somente desenho
                        </p>
                        <p className="mt-0.5 text-xs text-amber-900">
                          O OCR e a tradução automática são ignorados nesta página. Ao exportar o PDF ou pasta ZIP, a arte original é mantida intacta.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isRunningThisProject}
                      onClick={() => void handleToggleIllustrationOnly(currentPage)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <span>Permitir tradução nesta página</span>
                    </button>
                  </div>

                  {currentPage.imageDataUrl && (
                    <div className="mx-auto max-w-xl overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                      <img
                        src={currentPage.imageDataUrl}
                        alt={`Ilustração original — Página ${currentPage.pageNumber}`}
                        referrerPolicy="no-referrer"
                        className="block w-full h-auto"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <>
              {currentPage.status === "pending" && (
                <div className="py-16 text-center text-sm text-slate-500">
                  {isRunningThisProject
                    ? `Aguardando tradução cadenciada da Página ${currentPage.pageNumber}...`
                    : `Página ${currentPage.pageNumber} ainda não traduzida ou fora do intervalo selecionado.`}
                </div>
              )}

              {currentPage.status === "error" && (
                <div className="py-12 text-center space-y-2">
                  <p className="text-sm font-medium text-red-700">
                    Erro ao processar Página {currentPage.pageNumber}
                  </p>
                  <p className="text-xs text-slate-500">{currentPage.errorMessage}</p>
                </div>
              )}

              {currentPage.status === "done" && currentPage.segments.length === 0 && (
                <div className="py-12 text-center text-sm text-slate-500">
                  Nenhum texto identificável foi encontrado nesta página.
                </div>
              )}

              {currentPage.status === "done" && currentPage.segments.length > 0 && (
                <div
                  className={`grid gap-6 ${
                    currentPage.imageDataUrl && imageViewMode === "side_by_side"
                      ? "grid-cols-1 lg:grid-cols-12 items-start"
                      : "grid-cols-1"
                  }`}
                >
                  {/* Visual PDF / Manga / Scan Page with Interactive Overlays */}
                  {currentPage.imageDataUrl && imageViewMode !== "text_only" && (
                    <div
                      className={
                        imageViewMode === "side_by_side"
                          ? "lg:col-span-5"
                          : "max-w-3xl mx-auto w-full"
                      }
                    >
                      <div className="relative overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                        <img
                          src={currentPage.imageDataUrl}
                          alt={`Página ${currentPage.pageNumber}`}
                          referrerPolicy="no-referrer"
                          className="block w-full h-auto"
                        />

                        {currentPage.segments.map((seg) => {
                          if (!seg.box2d || seg.box2d.length < 4) return null;
                          const [ymin, xmin, ymax, xmax] = seg.box2d;
                          const isHovered = hoveredSegmentId === seg.id;
                          const isDocText = seg.regionType === "document_text";
                          const displayText = getDisplayTranslation(seg);
                          return (
                            <div
                              key={seg.id}
                              onMouseEnter={() => setHoveredSegmentId(seg.id)}
                              onMouseLeave={() => setHoveredSegmentId(null)}
                              style={{
                                top: `${ymin / 10}%`,
                                left: `${xmin / 10}%`,
                                width: `${Math.max(isDocText ? 2 : 8, (xmax - xmin) / 10)}%`,
                                height: isDocText
                                  ? `${Math.max(1.5, (ymax - ymin) / 10)}%`
                                  : undefined,
                                minHeight: isDocText
                                  ? undefined
                                  : `${Math.max(4, (ymax - ymin) / 10)}%`,
                              }}
                              className={`absolute flex transition-all overflow-hidden ${
                                imageViewMode === "overlay"
                                  ? isDocText
                                    ? "items-start justify-start bg-white/98 px-0.5 py-0 text-left text-[8.5px] leading-[1.12] text-slate-900"
                                    : "items-center justify-center rounded border border-slate-900/20 bg-white/95 px-1.5 py-1 text-center text-[11px] font-semibold leading-tight text-slate-900 shadow-sm"
                                  : isHovered
                                  ? "border-2 border-indigo-600 bg-indigo-500/15 rounded"
                                  : "border border-indigo-400/40 bg-transparent hover:bg-indigo-500/10 rounded"
                              }`}
                              title={displayText}
                            >
                              {imageViewMode === "overlay" ? displayText : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Segment-by-Segment Translation & Word Confirmation */}
                  {imageViewMode !== "overlay" && (
                    <div
                      className={
                        currentPage.imageDataUrl && imageViewMode === "side_by_side"
                          ? "lg:col-span-7 space-y-4"
                          : "space-y-4"
                      }
                    >
                      {currentPage.segments.map((seg) => {
                        const isHighlighted =
                          highlightLocation &&
                          highlightLocation.projectId === activeProject.id &&
                          highlightLocation.pageNumber === currentPage.pageNumber &&
                          highlightLocation.paragraphIndex === seg.paragraphIndex;

                        const translatedValue = getDisplayTranslation(seg);

                        return (
                          <div
                            key={seg.id}
                            onMouseEnter={() => setHoveredSegmentId(seg.id)}
                            onMouseLeave={() => setHoveredSegmentId(null)}
                            onClick={() => {
                              if (isHighlighted) onClearHighlight();
                            }}
                            className={`rounded-lg border p-4 transition-colors space-y-3 ${
                              isHighlighted || hoveredSegmentId === seg.id
                                ? "border-indigo-500 bg-indigo-50/40"
                                : "border-slate-200 bg-white"
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                              <span className="font-mono tabular-nums">
                                {seg.readingOrder ? `Leitura #${seg.readingOrder} · ` : ""}
                                Página {seg.pageNumber} · Parágrafo {seg.paragraphIndex} · Linhas{" "}
                                {seg.lineRange}
                                {seg.regionType === "document_text"
                                  ? " · layout PDF"
                                  : seg.regionType
                                  ? ` · ${seg.regionType}`
                                  : ""}
                              </span>

                              <div className="flex flex-wrap items-center gap-3">
                                <button
                                  type="button"
                                  disabled={isRunningThisProject}
                                  onClick={() => handleOpenInlineEdit(seg)}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-indigo-700 disabled:opacity-40 whitespace-nowrap"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                  <span>{translatedValue ? "Editar tradução" : "Inserir tradução"}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    const selected = window.getSelection()?.toString().trim();
                                    if (selected && selected.length <= 60) {
                                      onInspectTerm({
                                        term: selected,
                                        contextSentence: seg.originalText,
                                        sourceLanguage:
                                          currentPage.detectedLanguage?.code ||
                                          activeProject.confirmedSourceLanguage ||
                                          activeProject.sourceLanguage,
                                        targetLanguage: activeProject.targetLanguage,
                                        occurrence: {
                                          projectId: activeProject.id,
                                          projectTitle: activeProject.title,
                                          pageNumber: seg.pageNumber,
                                          paragraphIndex: seg.paragraphIndex,
                                          lineRange: seg.lineRange,
                                          snippet: seg.originalText.slice(0, 120),
                                        },
                                      });
                                    } else {
                                      setManualTermInput({ segment: seg, text: "" });
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 whitespace-nowrap"
                                >
                                  <BookMarked className="h-3.5 w-3.5" />
                                  <span>Confirmar palavra no banco</span>
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <div className="text-sm leading-relaxed text-slate-600">
                                {seg.originalText}
                              </div>

                              {editingSegmentId === seg.id ? (
                                <div className="space-y-2">
                                  <textarea
                                    rows={Math.max(2, Math.min(8, Math.ceil((editingSegmentText.length || 40) / 55)))}
                                    value={editingSegmentText}
                                    onChange={(e) => setEditingSegmentText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                        e.preventDefault();
                                        void handleSaveInlineEdit(seg, editingSegmentText, false);
                                      } else if (e.key === "Escape") {
                                        setEditingSegmentId(null);
                                        setEditingSegmentText("");
                                      }
                                    }}
                                    aria-label="Editar tradução do trecho"
                                    className="w-full rounded-lg border border-indigo-500 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                                    autoFocus
                                  />
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={savingEdit}
                                      onClick={() =>
                                        void handleSaveInlineEdit(seg, editingSegmentText, false)
                                      }
                                      className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                      <span>Salvar</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingEdit || !editingSegmentText.trim()}
                                      onClick={() =>
                                        void handleSaveInlineEdit(seg, editingSegmentText.trim(), true)
                                      }
                                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      <span>Salvar e aprovar</span>
                                    </button>
                                    {seg.editedTranslation !== undefined && seg.translatedText && (
                                      <button
                                        type="button"
                                        disabled={savingEdit}
                                        onClick={() => void handleRestoreOriginalTranslation(seg)}
                                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        <span>Restaurar original</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={savingEdit}
                                      onClick={() => {
                                        setEditingSegmentId(null);
                                        setEditingSegmentText("");
                                      }}
                                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                                    >
                                      Cancelar
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-1">
                                  <button
                                    type="button"
                                    disabled={isRunningThisProject}
                                    onClick={() => handleOpenInlineEdit(seg)}
                                    title="Clique para editar esta tradução"
                                    className="w-full rounded-md text-left text-sm font-medium leading-relaxed text-slate-900 hover:bg-slate-50 disabled:cursor-default disabled:hover:bg-transparent transition-colors"
                                  >
                                    {translatedValue || (
                                      <span className="font-normal italic text-slate-400">
                                        Aguardando tradução...
                                      </span>
                                    )}
                                  </button>
                                  {seg.editedTranslation !== undefined && (
                                    <span className="block text-[11px] text-indigo-600">
                                      Editada manualmente
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            {manualTermInput?.segment.id === seg.id && (
                              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                                <input
                                  type="text"
                                  value={manualTermInput.text}
                                  onChange={(e) =>
                                    setManualTermInput({ segment: seg, text: e.target.value })
                                  }
                                  placeholder="Digite a palavra ou expressão deste trecho..."
                                  className="flex-1 min-w-[200px] rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-600 focus:outline-none"
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!manualTermInput.text.trim()) return;
                                    onInspectTerm({
                                      term: manualTermInput.text.trim(),
                                      contextSentence: seg.originalText,
                                      sourceLanguage:
                                        currentPage.detectedLanguage?.code ||
                                        activeProject.confirmedSourceLanguage ||
                                        activeProject.sourceLanguage,
                                      targetLanguage: activeProject.targetLanguage,
                                      occurrence: {
                                        projectId: activeProject.id,
                                        projectTitle: activeProject.title,
                                        pageNumber: seg.pageNumber,
                                        paragraphIndex: seg.paragraphIndex,
                                        lineRange: seg.lineRange,
                                        snippet: seg.originalText.slice(0, 120),
                                      },
                                    });
                                    setManualTermInput(null);
                                  }}
                                  className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                                >
                                  Consultar e confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setManualTermInput(null)}
                                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600"
                                >
                                  Fechar
                                </button>
                              </div>
                            )}

                            {seg.keyTerms && seg.keyTerms.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                                <span className="text-xs text-slate-400 mr-1">Termos:</span>
                                {seg.keyTerms.map((term, tIdx) => (
                                  <button
                                    key={`${seg.id}-kt-${tIdx}`}
                                    type="button"
                                    onClick={() =>
                                      onInspectTerm({
                                        term: term.sourceTerm,
                                        initialTranslation: term.translatedTerm,
                                        contextSentence: seg.originalText,
                                        sourceLanguage:
                                          currentPage.detectedLanguage?.code ||
                                          activeProject.confirmedSourceLanguage ||
                                          activeProject.sourceLanguage,
                                        targetLanguage: activeProject.targetLanguage,
                                        occurrence: {
                                          projectId: activeProject.id,
                                          projectTitle: activeProject.title,
                                          pageNumber: seg.pageNumber,
                                          paragraphIndex: seg.paragraphIndex,
                                          lineRange: seg.lineRange,
                                          snippet: seg.originalText.slice(0, 120),
                                        },
                                      })
                                    }
                                    className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                                      term.uncertain
                                        ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                                        : "border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-400 hover:text-indigo-700"
                                    }`}
                                    title={
                                      term.uncertain
                                        ? "Termo com possível ambiguidade — clique para confirmar"
                                        : "Clique para editar ou salvar no Banco de Palavras"
                                    }
                                  >
                                    {term.sourceTerm} → {term.translatedTerm}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
