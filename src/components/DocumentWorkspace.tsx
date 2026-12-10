import { downloadFile } from "../lib/download";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileText,
  FolderDown,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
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
} from "../lib/documentEngine";
import {
  exportTranslatedDocx,
  exportTranslatedImagesZip,
  exportTranslatedPdf,
} from "../lib/exportEngine";
import { buildSegmentCoordinate, getDisplayTranslation } from "../lib/reviewEngine";
import { MangaBatchImporter, type QueuedMangaPage } from "./MangaBatchImporter";
import {
  getLanguageLabel,
  SOURCE_LANGUAGE_OPTIONS,
  TARGET_LANGUAGES,
  type LanguageCode,
  type MangaReadingDirection,
  type TranslatedPage,
  type TranslatedSegment,
  type TranslationProject,
  type WordOccurrence,
} from "../types/translation";

interface DocumentWorkspaceProps {
  projects: TranslationProject[];
  activeProjectId: string | null;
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

async function prepareProjectPages(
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
      if (page.extractionMode === "ocr_vision" && !page.imageDataUrl) {
        const payload = await extractSinglePagePayload(source, pageNumber, true);
        pages[pageNumber - 1] = { ...page, imageDataUrl: payload.previewDataUrl };
      }
      continue;
    }

    const payload = await extractSinglePagePayload(source, pageNumber, source.kind === "pdf_scan");
    const paragraphs = payload.mode === "text"
      ? payload.paragraphs ?? []
      : [{ paragraphIndex: 1, lineRange: "1", text: "" }];

    const segments = paragraphs.map(({ paragraphIndex, lineRange, text }) => {
      const segment: TranslatedSegment = {
        id: `${project.id}-p${pageNumber}-r${paragraphIndex}`,
        pageNumber,
        paragraphIndex,
        lineRange,
        originalText: text,
        translatedText: "",
        keyTerms: [],
      };
      return { ...segment, coordinate: buildSegmentCoordinate(project.id, segment) };
    });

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
  const [targetLang, setTargetLang] = useState<Exclude<LanguageCode, "auto">>("en");
  const [treatPdfAsImages, setTreatPdfAsImages] = useState(false);
  const [pageRangeStart, setPageRangeStart] = useState(1);
  const [pageRangeEnd, setPageRangeEnd] = useState<number | "">("");
  const [loadingFile, setLoadingFile] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  // Reader state
  const [selectedPageNum, setSelectedPageNum] = useState(1);
  const [imageViewMode, setImageViewMode] = useState<"side_by_side" | "overlay" | "text_only">(
    "side_by_side"
  );
  const [hoveredSegmentId, setHoveredSegmentId] = useState<string | null>(null);
  const [manualTermInput, setManualTermInput] = useState<{
    segment: TranslatedSegment;
    text: string;
  } | null>(null);
  const [isExportingImage, setIsExportingImage] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [reattachError, setReattachError] = useState<string | null>(null);
  const [reattaching, setReattaching] = useState(false);
  const [exportPartial, setExportPartial] = useState(false);

  // Cleanup active document sources on unmount
  useEffect(() => {
    const map = sourcesRef.current;
    return () => {
      map.forEach((src) => src.cleanup());
      map.clear();
    };
  }, []);

  const mangaBatchRef = useRef(mangaBatchPages);
  mangaBatchRef.current = mangaBatchPages;
  useEffect(() => () => {
    for (const page of mangaBatchRef.current) URL.revokeObjectURL(page.previewUrl);
  }, []);

  // Handle jump from Word Bank
  useEffect(() => {
    if (highlightLocation && activeProject?.id === highlightLocation.projectId) {
      setSelectedPageNum(highlightLocation.pageNumber);
      setComposerOpen(false);
    }
  }, [highlightLocation, activeProject?.id]);

  useEffect(() => {
    setImageViewMode("side_by_side");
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

  const handleImportDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    setComposerError(null);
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

      const emptyPages: TranslatedPage[] = Array.from({ length: source.totalPages }, (_, i) => ({
        pageNumber: i + 1,
        sourceFileName: source.imageFiles?.[i]?.name,
        status: "pending",
        extractionMode:
          source.kind === "pdf_scan" || source.kind === "manga_image" ? "ocr_vision" : "text",
        segments: [],
      }));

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
        cadence: "balanced",
        startPage: safeStart,
        endPage: safeEnd,
        status: "idle",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pages: emptyPages,
      };

      try {
        if (!(await onSaveProject(await prepareProjectPages(newProject, source)))) {
          source.cleanup();
          return;
        }
        sourcesRef.current.set(projectId, source);
      } catch (err) {
        source.cleanup();
        throw err;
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

    } catch (err) {
      setComposerError(err instanceof Error ? err.message : "Não foi possível preparar o arquivo.");
    } finally {
      setLoadingFile(false);
    }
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
    setSourceLang("auto");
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
        if (byName.size !== files.length || paths.length !== files.length ||
            new Set(paths).size !== files.length || paths.some((name) => !byName.has(name!))) {
          throw new Error("Selecione as imagens originais com os mesmos nomes e sem duplicatas.");
        }
        orderedFiles = paths.map((name) => byName.get(name!)!);
      }

      const source = await loadFilesAsDocumentSource(orderedFiles, activeProject.kind === "pdf_scan");
      try {
        if (source.kind !== activeProject.kind || source.totalPages !== activeProject.totalPages ||
            source.fileSizeBytes !== activeProject.fileSizeBytes ||
            (source.kind !== "manga_image" && source.fileName !== activeProject.fileName)) {
          throw new Error("O arquivo selecionado não corresponde aos dados do original.");
        }
        if (!(await onSaveProject(await prepareProjectPages(activeProject, source)))) {
          source.cleanup();
          return;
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
    const donePages = translatedPages.map((page) => ({
      ...page,
      segments: page.segments.filter(isExportable),
    })).filter((page) => page.segments.length > 0);
    const exportProject = { ...activeProject, pages: donePages };
    if (donePages.length === 0) return;

    if (format === "docx") {
      setExportStatus("Gerando documento Word (.docx)...");
      try {
        await exportTranslatedDocx(exportProject);
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Erro ao gerar Word (.docx).");
      } finally {
        setExportStatus(null);
      }
      return;
    }

    if (format === "pdf") {
      setExportStatus("Montando PDF traduzido...");
      try {
        const source = sourcesRef.current.get(activeProject.id);
        await exportTranslatedPdf(exportProject, source, (cur, tot) => {
          setExportStatus(`Montando PDF traduzido: página ${cur} de ${tot}...`);
        });
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Erro ao gerar PDF traduzido.");
      } finally {
        setExportStatus(null);
      }
      return;
    }

    if (format === "zip") {
      setExportStatus("Montando pasta de imagens (.zip)...");
      try {
        const source = sourcesRef.current.get(activeProject.id);
        await exportTranslatedImagesZip(exportProject, source, (cur, tot) => {
          setExportStatus(`Montando pasta de imagens: página ${cur} de ${tot}...`);
        });
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Erro ao gerar pasta ZIP.");
      } finally {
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
            segments: p.segments.map((segment) => ({ ...segment, translatedText: getDisplayTranslation(segment) })),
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
      await downloadFile(blob, `${activeProject.title}-traduzido.${format}`);
    } catch {
      setExportError("Falha ao exportar a tradução.");
    }
  };

  const handleDownloadTranslatedMangaPage = async (page: TranslatedPage) => {
    if (!page.imageDataUrl) return;
    setIsExportingImage(true);
    try {
      const pngUrl = await renderTranslatedImageOverlay(page.imageDataUrl, page.segments);
      const response = await fetch(pngUrl);
      await downloadFile(await response.blob(), `${activeProject?.title || "pagina"}-pag-${page.pageNumber}-traduzida.png`);
    } catch {
      setExportError("Falha ao exportar a imagem.");
    } finally {
      setIsExportingImage(false);
    }
  };

  const currentPage = useMemo(() => {
    if (!activeProject) return null;
    return activeProject.pages.find((p) => p.pageNumber === selectedPageNum) || null;
  }, [activeProject, selectedPageNum]);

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
  const translatedPages = activeProject?.pages.filter((page) =>
    page.status === "done" && page.segments.some((segment) => getDisplayTranslation(segment).trim())
  ) ?? [];
  const segmentCount = activeProject?.pages.reduce((total, page) => total + page.segments.length, 0) ?? 0;
  const approvedCount = translatedPages.reduce((total, page) => total + page.segments.filter(
    (segment) => segment.reviewStatus === "approved" && getDisplayTranslation(segment).trim()
  ).length, 0);
  const isExportable = (segment: TranslatedSegment) =>
    Boolean(getDisplayTranslation(segment).trim()) && (exportPartial || segment.reviewStatus === "approved");
  const exportDisabled = Boolean(exportStatus) || !translatedPages.some((page) => page.segments.some(isExportable));
  const missingOriginal = activeProject?.pages.some((page) =>
    page.status === "done" && page.extractionMode === "ocr_vision" && !page.imageDataUrl
  );
  const hasImageOverlay = currentPage?.segments.some((segment) => segment.box2d);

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
              Envie PDFs escritos ou escaneados como imagem, arquivos Word (.docx), texto corrido ou páginas de mangá. Depois de importar, abra a revisão para digitar as traduções.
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
                  PDF com texto, PDF escaneado, Word (.docx) ou .txt. Ao enviar múltiplas imagens, você organiza a sequência na aba Lote de Mangá.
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
                          id: `mimg-${Date.now()}-${idx}`,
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
                  Abrir todas as páginas do PDF como imagens para tradução manual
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
          <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2 lg:grid-cols-3">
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
                    {l.code === "auto" ? "Não informado" : l.label}
                  </option>
                ))}
              </select>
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

          {composerError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {composerError}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="submit"
              disabled={loadingFile}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-3 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50 sm:w-auto"
            >
              {loadingFile ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Preparando páginas...</span>
                </>
              ) : (
                <>
                  <span>Importar para tradução manual</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* Active Project Workspace */}
      {activeProject && !composerOpen && (
        <div className="space-y-5">
          {/* Project summary */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <p className="text-sm text-slate-700">
              {rangeDone} / {rangeTotal} páginas preparadas · intervalo {activeProject.startPage}–{activeProject.endPage}
            </p>
            {/* Translated File Delivery Bar */}
            {translatedPages.length > 0 && (
              <div className="flex flex-col gap-3 border-t border-slate-100 pt-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs text-slate-600">
                  {exportStatus ? (
                    <span className="inline-flex items-center gap-2 font-medium text-indigo-700">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{exportStatus}</span>
                    </span>
                  ) : (
                    <span>
                      {approvedCount} de {segmentCount} trechos aprovados.
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={exportPartial}
                      onChange={(e) => setExportPartial(e.target.checked)}
                    />
                    Incluir traduções ainda não aprovadas
                  </label>
                  <button
                    type="button"
                    disabled={exportDisabled}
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
                    disabled={exportDisabled}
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

            {exportError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {exportError}
              </div>
            )}

            {/* Re-attach prompt if loaded from IndexedDB across browser refresh */}
            {!hasSourceAttached &&
              (activeProject.status !== "completed" || missingOriginal) && (
                <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-slate-600">
                    {activeProject.status === "completed"
                      ? `Reanexe o original (${activeProject.fileName}) para recuperar as imagens na revisão.`
                      : `Para importar as páginas restantes, reanexe o arquivo original (${activeProject.fileName}).`}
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
            {(reattachError || activeProject.errorMessage) && (
              <div className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 sm:flex-row sm:items-center sm:justify-between">
                <span role="alert">{reattachError || activeProject.errorMessage}</span>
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
                  {currentPage.extractionMode === "ocr_vision" ? "Imagem" : "Texto"}
                  {activeProject.kind === "manga_image"
                    ? ` · Ordem: ${
                        activeProject.readingDirection === "ltr_comic"
                          ? "Esquerda → Direita"
                          : "Direita → Esquerda"
                      }`
                    : ""}
                  {currentPage.detectedLanguage
                    ? ` · ${currentPage.detectedLanguage.name} (${Math.round(
                        currentPage.detectedLanguage.confidence * 100
                      )}%)`
                    : ""}
                </span>
              )}
            </div>

            {currentPage?.imageDataUrl && (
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
                      <span>Sobreposto</span>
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
                    <span>{isExportingImage ? "Gerando..." : "Baixar imagem traduzida"}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Page Content Area */}
          {currentPage && (
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              {currentPage.status === "pending" && (
                <div className="py-16 text-center text-sm text-slate-500">
                  Página {currentPage.pageNumber} ainda não importada ou fora do intervalo selecionado.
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
                  {/* Visual Manga / Scan Image Canvas with Interactive Overlays */}
                  {currentPage.imageDataUrl && imageViewMode !== "text_only" && (
                    <div
                      className={
                        imageViewMode === "side_by_side" ? "lg:col-span-5" : "max-w-3xl mx-auto w-full"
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
                          return (
                            <div
                              key={seg.id}
                              onMouseEnter={() => setHoveredSegmentId(seg.id)}
                              onMouseLeave={() => setHoveredSegmentId(null)}
                              style={{
                                top: `${ymin / 10}%`,
                                left: `${xmin / 10}%`,
                                width: `${Math.max(8, (xmax - xmin) / 10)}%`,
                                minHeight: `${Math.max(4, (ymax - ymin) / 10)}%`,
                              }}
                              className={`absolute flex items-center justify-center rounded transition-all ${
                                imageViewMode === "overlay"
                                  ? "border border-slate-900/20 bg-white/95 px-1.5 py-1 text-center text-[11px] font-semibold leading-tight text-slate-900 shadow-sm"
                                  : isHovered
                                  ? "border-2 border-indigo-600 bg-indigo-500/15"
                                  : "border border-indigo-400/40 bg-transparent hover:bg-indigo-500/10"
                              }`}
                              title={getDisplayTranslation(seg)}
                            >
                              {imageViewMode === "overlay" ? getDisplayTranslation(seg) : null}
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
                                {seg.regionType ? ` · ${seg.regionType}` : ""}
                              </span>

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

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <div className="text-sm leading-relaxed text-slate-600">
                                {seg.originalText}
                              </div>
                              <div className="text-sm font-medium leading-relaxed text-slate-900">
                                {getDisplayTranslation(seg)}
                              </div>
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
            </div>
          )}
        </div>
      )}
    </div>
  );
};
