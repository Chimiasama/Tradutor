import { buildCsvBlob } from "../lib/csv";
import { downloadFile } from "../lib/download";
import React, { useMemo, useState } from "react";
import { ArrowUpRight, Download, Plus, Search, Trash2 } from "lucide-react";
import {
  getLanguageLabel,
  TARGET_LANGUAGES,
  type WordBankEntry,
} from "../types/translation";

interface WordBankViewProps {
  entries: WordBankEntry[];
  onAddManualEntry: (payload: {
    sourceTerm: string;
    targetTerm: string;
    sourceLanguage: string;
    targetLanguage: string;
    note?: string;
  }) => Promise<boolean>;
  onUpdateEntry: (id: string, targetTerm: string) => Promise<boolean>;
  onDeleteEntry: (id: string) => Promise<boolean>;
  onJumpToLocation: (projectId: string, pageNumber: number, paragraphIndex: number) => void;
}

export const WordBankView: React.FC<WordBankViewProps> = ({
  entries,
  onAddManualEntry,
  onUpdateEntry,
  onDeleteEntry,
  onJumpToLocation,
}) => {
  const [search, setSearch] = useState("");
  const [langFilter, setLangFilter] = useState("all");
  const [showAddForm, setShowAddForm] = useState(false);
  const [newSource, setNewSource] = useState("");
  const [newTarget, setNewTarget] = useState("");
  const [newSourceLang, setNewSourceLang] = useState("ja");
  const [newTargetLang, setNewTargetLang] = useState("pt");
  const [newNote, setNewNote] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((item) => {
      if (langFilter !== "all" && item.targetLanguage !== langFilter && item.sourceLanguage !== langFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.sourceTerm.toLowerCase().includes(q) ||
        item.targetTerm.toLowerCase().includes(q) ||
        (item.note && item.note.toLowerCase().includes(q))
      );
    });
  }, [entries, search, langFilter]);

  const [exportError, setExportError] = useState(false);
  const handleExportCsv = async () => {
    setExportError(false);
    const headers = ["Termo Original", "Tradução Confirmada", "Origem", "Destino", "Leitura", "Localizações", "Nota"];
    const rows = filtered.map((e) => {
      const locs = e.occurrences
        .map((o) => `${o.projectTitle} (Pág. ${o.pageNumber}, Parág. ${o.paragraphIndex}, Linhas ${o.lineRange})`)
        .join(" | ");
      return [
        e.sourceTerm,
        e.targetTerm,
        e.sourceLanguage,
        e.targetLanguage,
        e.readingOrPronunciation || "",
        locs,
        e.note || "",
      ];
    });
    const blob = buildCsvBlob(headers, rows);
    try {
      await downloadFile(blob, "banco-de-palavras.csv");
    } catch {
      setExportError(true);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSource.trim() || !newTarget.trim()) return;
    const saved = await onAddManualEntry({
      sourceTerm: newSource.trim(),
      targetTerm: newTarget.trim(),
      sourceLanguage: newSourceLang,
      targetLanguage: newTargetLang,
      note: newNote.trim() || undefined,
    });
    if (!saved) return;
    setNewSource("");
    setNewTarget("");
    setNewNote("");
    setShowAddForm(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Banco de Palavras</h2>
          <p className="mt-1 text-sm text-slate-600">
            Termos confirmados são aplicados automaticamente nas próximas páginas e mantêm o registro exato de página, parágrafo e linha.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Adicionar termo</span>
          </button>
        </div>
      </div>

      {exportError && <p role="alert" className="text-sm text-red-800">Falha ao exportar o Banco de Palavras.</p>}

      {showAddForm && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Termo original</label>
              <input
                type="text"
                value={newSource}
                onChange={(e) => setNewSource(e.target.value)}
                placeholder="Ex: 図書館"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Tradução confirmada</label>
              <input
                type="text"
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
                placeholder="Ex: Biblioteca"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Idioma de origem</label>
              <select
                value={newSourceLang}
                onChange={(e) => setNewSourceLang(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
              >
                {TARGET_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.nativeName})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Idioma de destino</label>
              <select
                value={newTargetLang}
                onChange={(e) => setNewTargetLang(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
              >
                {TARGET_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.nativeName})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label className="mb-1 block text-xs font-medium text-slate-700">Observação (opcional)</label>
              <input
                type="text"
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="Contexto ou regra de tradução"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
              >
                Salvar termo
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Filter */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar palavra, tradução ou nota..."
            className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            value={langFilter}
            onChange={(e) => setLangFilter(e.target.value)}
            aria-label="Filtrar por idioma"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-600 focus:outline-none"
          >
            <option value="all">Todos os idiomas ({entries.length})</option>
            {TARGET_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label} ({l.nativeName})
              </option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
          <p className="text-base font-medium text-slate-900">Nenhum termo no Banco de Palavras ainda</p>
          <p className="mt-1.5 text-sm text-slate-500 max-w-md mx-auto">
            Clique em qualquer palavra ou termo sinalizado durante a tradução de documentos ou mangás para confirmar sua tradução e gravar sua página, parágrafo e linha exata.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Original</th>
                <th className="px-4 py-3">Tradução confirmada</th>
                <th className="px-4 py-3">Par de idiomas</th>
                <th className="px-4 py-3">Localização (Página · Parág. · Linha)</th>
                <th className="px-4 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="px-4 py-3 align-top">
                    <div className="font-medium text-slate-900">{entry.sourceTerm}</div>
                    {entry.readingOrPronunciation && (
                      <div className="mt-0.5 text-xs font-mono text-slate-500">
                        {entry.readingOrPronunciation}
                      </div>
                    )}
                  </td>

                  <td className="px-4 py-3 align-top">
                    {editingId === entry.id ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={editingValue}
                          onChange={(e) => setEditingValue(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === "Enter" && editingValue.trim()) {
                              if (await onUpdateEntry(entry.id, editingValue.trim())) {
                                setEditingId(null);
                              }
                            } else if (e.key === "Escape") {
                              setEditingId(null);
                            }
                          }}
                          className="w-40 rounded border border-indigo-500 px-2 py-1 text-sm focus:outline-none"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            if (editingValue.trim() && await onUpdateEntry(entry.id, editingValue.trim())) {
                              setEditingId(null);
                            }
                          }}
                          className="rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white"
                        >
                          OK
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(entry.id);
                          setEditingValue(entry.targetTerm);
                        }}
                        className="text-left font-medium text-indigo-700 hover:underline"
                        title="Clique para editar tradução"
                      >
                        {entry.targetTerm}
                      </button>
                    )}
                    {entry.note && (
                      <p className="mt-0.5 text-xs text-slate-500 max-w-xs">{entry.note}</p>
                    )}
                  </td>

                  <td className="px-4 py-3 align-top text-xs text-slate-600 whitespace-nowrap">
                    {getLanguageLabel(entry.sourceLanguage)} → {getLanguageLabel(entry.targetLanguage)}
                  </td>

                  <td className="px-4 py-3 align-top">
                    {entry.occurrences.length === 0 ? (
                      <span className="text-xs text-slate-400">Adicionado manualmente</span>
                    ) : (
                      <div className="space-y-1.5">
                        {entry.occurrences.slice(0, 3).map((occ, idx) => (
                          <button
                            key={`${occ.projectId}-${occ.pageNumber}-${idx}`}
                            type="button"
                            onClick={() =>
                              onJumpToLocation(occ.projectId, occ.pageNumber, occ.paragraphIndex)
                            }
                            className="group flex items-center gap-1.5 text-left text-xs text-slate-600 hover:text-indigo-700"
                          >
                            <span className="font-mono tabular-nums text-slate-800 group-hover:text-indigo-700">
                              {occ.projectTitle} · Pág. {occ.pageNumber} · Parág. {occ.paragraphIndex} · L.{" "}
                              {occ.lineRange}
                            </span>
                            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-60 group-hover:opacity-100" />
                          </button>
                        ))}
                      </div>
                    )}
                  </td>

                  <td className="px-4 py-3 align-top text-right">
                    <button
                      type="button"
                      onClick={() => onDeleteEntry(entry.id)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={`Remover ${entry.sourceTerm}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
