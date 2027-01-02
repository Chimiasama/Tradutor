/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookMarked,
  ClipboardCheck,
  FileText,
  Menu,
  Trash2,
  X,
} from "lucide-react";
import { DocumentWorkspace } from "./components/DocumentWorkspace";
import { TermInspectorPanel } from "./components/TermInspectorPanel";
import { TranslationReviewWorkspace } from "./components/TranslationReviewWorkspace";
import { WordBankView } from "./components/WordBankView";
import { createBackup, readBackup } from "./lib/backup";
import { downloadFile } from "./lib/download";
import { sameTerm } from "./lib/reviewEngine";
import {
  deleteProjectById,
  deleteWordBankEntry,
  getAllProjects,
  getAllReviewFlags,
  getAllWordBankEntries,
  saveProject,
  saveProjectAndReviewFlags,
  restoreLibrary,
  saveWordBankEntry,
} from "./lib/db";
import {
  TARGET_LANGUAGES,
  type TranslationProject,
  type UncertaintyFlag,
  type WordBankEntry,
  type WordOccurrence,
} from "./types/translation";

type WorkspaceTab = "documents" | "review" | "wordbank";

interface InspectingTermState {
  term: string;
  initialTranslation?: string;
  contextSentence: string;
  sourceLanguage: string;
  targetLanguage: string;
  occurrence: WordOccurrence;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("documents");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [projects, setProjects] = useState<TranslationProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [wordBank, setWordBank] = useState<WordBankEntry[]>([]);
  const wordsRef = useRef<WordBankEntry[]>([]);
  const [reviewFlags, setReviewFlags] = useState<UncertaintyFlag[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [storageMessage, setStorageMessage] = useState<{ error: boolean; text: string }>();
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const activeWritesRef = useRef(0);
  const backupMenuRef = useRef<HTMLDetailsElement | null>(null);
  const [saving, setSaving] = useState(false);

  const [inspectingTerm, setInspectingTerm] = useState<InspectingTermState | null>(null);
  const [highlightLocation, setHighlightLocation] = useState<{
    projectId: string;
    pageNumber: number;
    paragraphIndex: number;
  } | null>(null);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      const menu = backupMenuRef.current;
      if (menu && menu.open && !menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  useEffect(() => {
    let mounted = true;
    Promise.all([getAllProjects(), getAllWordBankEntries(), getAllReviewFlags()]).then(
      ([loadedProjects, loadedWords, loadedFlags]) => {
        if (!mounted) return;
        // Recover any project that was mid-run when tab closed
        const normalizedProjects = loadedProjects.map((p) =>
          p.status === "running"
            ? {
                ...p,
                status: "paused" as const,
                pages: p.pages.map((pg) =>
                  pg.status === "processing" ? { ...pg, status: "pending" as const } : pg
                ),
              }
            : p
        );
        setProjects(normalizedProjects);
        if (normalizedProjects.length > 0) {
          setActiveProjectId(normalizedProjects[0].id);
        }
        wordsRef.current = loadedWords;
        setWordBank(loadedWords);
        setReviewFlags(loadedFlags);
      }
    ).catch(() => {
      if (mounted) setStorageMessage({ error: true, text: "Falha ao abrir os dados locais. Recarregue o aplicativo para tentar novamente." });
    }).finally(() => {
      if (mounted) setLoadingLibrary(false);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const writeLibrary = useCallback((write: () => Promise<void>): Promise<boolean> => {
    activeWritesRef.current += 1;
    setSaving(true);
    setStorageMessage(undefined);

    const run = async (): Promise<boolean> => {
      try {
        await write();
        setStorageMessage({ error: false, text: "Dados salvos neste dispositivo." });
        return true;
      } catch (error) {
        const duplicate = error instanceof DOMException && error.name === "ConstraintError";
        setStorageMessage({
          error: true,
          text: duplicate
            ? "A cópia contém registros que já existem. Nenhum dado foi substituído."
            : "Falha ao gravar neste dispositivo. Verifique o espaço disponível e tente novamente.",
        });
        return false;
      } finally {
        activeWritesRef.current -= 1;
        if (activeWritesRef.current === 0) {
          setSaving(false);
        }
      }
    };

    const resultPromise = writeQueueRef.current.then(run, run);
    writeQueueRef.current = resultPromise.then(
      () => undefined,
      () => undefined
    );
    return resultPromise;
  }, []);

  const handleSaveProject = useCallback(
    async (project: TranslationProject, flags: UncertaintyFlag[] = []) =>
      writeLibrary(async () => {
        if (flags.length) {
          await saveProjectAndReviewFlags(project, flags);
          setReviewFlags((prev) => [...flags, ...prev.filter((f) => !flags.some((saved) => saved.id === f.id))]);
        } else {
          await saveProject(project);
        }
        setProjects((prev) =>
          [project, ...prev.filter((p) => p.id !== project.id)].sort((a, b) => b.updatedAt - a.updatedAt)
        );
      }),
    [writeLibrary]
  );

  const handleDeleteProject = async (id: string) => {
    if (!window.confirm("Excluir este projeto e suas marcações de revisão?")) return;
    await writeLibrary(async () => {
      await deleteProjectById(id);
      try {
        const prefix = `poliglota:rascunho:${id}:`;
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key && key.startsWith(prefix)) localStorage.removeItem(key);
        }
      } catch {
        // Ignore storage cleanup errors
      }
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== id);
        setActiveProjectId((curr) => (curr === id ? next[0]?.id ?? null : curr));
        return next;
      });
      setReviewFlags((prev) => prev.filter((flag) => flag.projectId !== id));
    });
  };

  const handleSaveWordToBank = (payload: {
    sourceTerm: string;
    targetTerm: string;
    sourceLanguage: string;
    targetLanguage: string;
    readingOrPronunciation?: string;
    partOfSpeech?: string;
    note?: string;
    derivedFromReview?: boolean;
    occurrence?: WordOccurrence;
  }) => writeLibrary(async () => {
    const { occurrence, ...fields } = payload;
    const existing = wordsRef.current.find((entry) => sameTerm(entry, fields));
    const occurrences = existing?.occurrences ?? [];
    const hasOccurrence = occurrence && occurrences.some((item) =>
      item.projectId === occurrence.projectId && item.pageNumber === occurrence.pageNumber &&
      item.paragraphIndex === occurrence.paragraphIndex && item.lineRange === occurrence.lineRange
    );
    const entry: WordBankEntry = {
      ...fields,
      id: existing?.id ?? crypto.randomUUID(),
      readingOrPronunciation: fields.readingOrPronunciation ?? existing?.readingOrPronunciation,
      partOfSpeech: fields.partOfSpeech ?? existing?.partOfSpeech,
      note: fields.note ?? existing?.note,
      derivedFromReview: fields.derivedFromReview ?? existing?.derivedFromReview,
      confirmed: true,
      createdAt: existing?.createdAt ?? Date.now(),
      occurrences: occurrence && !hasOccurrence ? [occurrence, ...occurrences] : occurrences,
    };
    await saveWordBankEntry(entry);
    wordsRef.current = existing
      ? wordsRef.current.map((item) => item.id === entry.id ? entry : item)
      : [entry, ...wordsRef.current];
    setWordBank(wordsRef.current);
  });

  const handleUpdateWordBankEntry = (id: string, targetTerm: string) => writeLibrary(async () => {
    const existing = wordsRef.current.find((entry) => entry.id === id);
    if (!existing) return;
    const entry = { ...existing, targetTerm };
    await saveWordBankEntry(entry);
    wordsRef.current = wordsRef.current.map((item) => item.id === id ? entry : item);
    setWordBank(wordsRef.current);
  });

  const handleDeleteWordBankEntry = (id: string) => writeLibrary(async () => {
    await deleteWordBankEntry(id);
    wordsRef.current = wordsRef.current.filter((entry) => entry.id !== id);
    setWordBank(wordsRef.current);
  });

  const handleJumpToLocation = useCallback(
    (projectId: string, pageNumber: number, paragraphIndex: number) => {
      const target = projects.find((p) => p.id === projectId);
      if (!target) return;
      setActiveProjectId(projectId);
      setHighlightLocation({ projectId, pageNumber, paragraphIndex });
      setActiveTab("documents");
    },
    [projects]
  );

  const handleBackup = async () => {
    setStorageMessage(undefined);
    try {
      await downloadFile(createBackup({ projects, wordBank, reviewFlags }), "poliglota-backup.json");
    } catch {
      setStorageMessage({ error: true, text: "Falha ao exportar a cópia de segurança." });
    }
  };

  const handleRestore = async (file: File) => {
    let data: Awaited<ReturnType<typeof readBackup>>;
    try {
      data = await readBackup(file);
    } catch {
      setStorageMessage({ error: true, text: "Arquivo inválido. Selecione uma cópia de segurança do Poliglota Studio." });
      return;
    }
    await writeLibrary(async () => {
      await restoreLibrary(data);
      setProjects((prev) => [...prev, ...data.projects].sort((a, b) => b.updatedAt - a.updatedAt));
      wordsRef.current = [...wordsRef.current, ...data.wordBank];
      setWordBank(wordsRef.current);
      setReviewFlags((prev) => [...prev, ...data.reviewFlags]);
      setActiveProjectId((previous) => previous ?? data.projects[0]?.id ?? null);
    });
  };

  const openFlagsCount = reviewFlags.filter((f) => f.status === "open").length;

  const breadcrumbLabel =
    activeTab === "documents"
      ? "Documentos, PDF Scan, Word e Mangás"
      : activeTab === "review"
      ? "Revisão Interativa e Glossário"
      : "Banco de Palavras e Localizações";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/35 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Workspace Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-68 flex-col border-r border-slate-200 bg-white transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Poliglota Studio
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Fechar menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 p-3 border-b border-slate-200" aria-label="Modos de trabalho">
          <button
            type="button"
            onClick={() => {
              setActiveTab("documents");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "documents"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <FileText className="h-4 w-4 shrink-0" />
            <span>Documentos e Mangás</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("review");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "review"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <span className="flex items-center gap-3">
              <ClipboardCheck className="h-4 w-4 shrink-0" />
              <span>Revisão Interativa</span>
            </span>
            {openFlagsCount > 0 && (
              <span className="font-mono tabular-nums text-xs text-amber-700">
                {openFlagsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("wordbank");
              setMobileMenuOpen(false);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === "wordbank"
                ? "bg-indigo-50 text-indigo-700"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <span className="flex items-center gap-3">
              <BookMarked className="h-4 w-4 shrink-0" />
              <span>Banco de Palavras</span>
            </span>
            <span className="font-mono tabular-nums text-xs text-slate-500">
              {wordBank.length}
            </span>
          </button>
        </nav>

        {/* Project History */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          <div className="px-2 pt-1 text-xs font-medium text-slate-400">
            Traduções recentes
          </div>

          {projects.length === 0 ? (
            <p className="px-2 py-2 text-xs text-slate-400">
              Nenhum documento processado ainda.
            </p>
          ) : (
            <div className="space-y-1">
              {projects.map((proj) => {
                const isSelected = activeProjectId === proj.id && activeTab === "documents";
                return (
                  <div
                    key={proj.id}
                    className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs transition-colors ${
                      isSelected
                        ? "bg-slate-100 text-slate-900 font-medium"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveProjectId(proj.id);
                        setActiveTab("documents");
                        setMobileMenuOpen(false);
                      }}
                      className="flex-1 truncate text-left pr-2"
                    >
                      <div className="truncate">{proj.title}</div>
                      <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-400">
                        {proj.processedPages}/{proj.totalPages} pág. ·{" "}
                        {proj.targetLanguage.toUpperCase()}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(proj.id)}
                      className="rounded p-1 text-slate-400 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 hover:bg-red-50 hover:text-red-600 focus:opacity-100"
                      aria-label={`Excluir ${proj.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Supported Languages Footer */}
        <div className="border-t border-slate-200 px-4 py-3.5">
          <div className="text-xs font-medium text-slate-700">Idiomas disponíveis</div>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            {TARGET_LANGUAGES.map((l) => l.label).join(" · ")}
          </p>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-5 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 lg:hidden"
              aria-label="Abrir navegação"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="truncate text-sm font-medium text-slate-600">
              Estúdio <span className="mx-1.5 text-slate-300">/</span>
              <span className="text-slate-900">{breadcrumbLabel}</span>
            </div>
          </div>

          <details ref={backupMenuRef} className="relative shrink-0 text-sm">
            <summary className="cursor-pointer rounded-md border border-slate-200 px-3 py-2">Backup</summary>
            <div className="absolute right-0 z-20 mt-2 grid w-52 gap-1 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
              <button
                type="button"
                disabled={loadingLibrary || saving}
                onClick={() => {
                  if (backupMenuRef.current) backupMenuRef.current.open = false;
                  void handleBackup();
                }}
                className="rounded-md px-3 py-2 text-left hover:bg-slate-100"
              >
                Baixar cópia
              </button>
              <label className="cursor-pointer rounded-md px-3 py-2 hover:bg-slate-100 focus-within:ring">
                Restaurar cópia
                <input
                  aria-label="Restaurar cópia"
                  className="sr-only"
                  type="file"
                  accept=".json,application/json"
                  disabled={loadingLibrary || saving}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (backupMenuRef.current) backupMenuRef.current.open = false;
                    if (file) void handleRestore(file);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
          </details>
        </header>

        {(saving || storageMessage) && (
          <p
            role={storageMessage?.error ? "alert" : "status"}
            className={`px-4 py-2 text-sm sm:px-6 ${storageMessage?.error ? "bg-red-50 text-red-800" : "bg-slate-100 text-slate-700"}`}
          >
            {saving ? "Salvando…" : storageMessage?.text}
          </p>
        )}
        <main aria-busy={loadingLibrary || saving} className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {!loadingLibrary && activeTab === "documents" && (
            <DocumentWorkspace
              projects={projects}
              activeProjectId={activeProjectId}
              wordBank={wordBank}
              highlightLocation={highlightLocation}
              onSelectProject={setActiveProjectId}
              onSaveProject={handleSaveProject}
              onInspectTerm={setInspectingTerm}
              onClearHighlight={() => setHighlightLocation(null)}
              onOpenReview={() => setActiveTab("review")}
            />
          )}

          {!loadingLibrary && activeTab === "review" && (
            <TranslationReviewWorkspace
              projects={projects}
              activeProjectId={activeProjectId}
              wordBank={wordBank}
              reviewFlags={reviewFlags}
              onSelectProject={setActiveProjectId}
              onSaveProject={handleSaveProject}
              onSaveWordToBank={handleSaveWordToBank}
              onInspectTerm={setInspectingTerm}
              onGoToDocuments={() => setActiveTab("documents")}
            />
          )}

          {!loadingLibrary && activeTab === "wordbank" && (
            <WordBankView
              entries={wordBank}
              onAddManualEntry={handleSaveWordToBank}
              onUpdateEntry={handleUpdateWordBankEntry}
              onDeleteEntry={handleDeleteWordBankEntry}
              onJumpToLocation={handleJumpToLocation}
            />
          )}
        </main>
      </div>

      {inspectingTerm && (
        <TermInspectorPanel
          key={JSON.stringify([inspectingTerm.term, inspectingTerm.occurrence])}
          term={inspectingTerm.term}
          initialTranslation={inspectingTerm.initialTranslation}
          contextSentence={inspectingTerm.contextSentence}
          sourceLanguage={inspectingTerm.sourceLanguage}
          targetLanguage={inspectingTerm.targetLanguage}
          occurrence={inspectingTerm.occurrence}
          onSaveWord={(payload) => handleSaveWordToBank(payload)}
          onClose={() => setInspectingTerm(null)}
        />
      )}
    </div>
  );
}
