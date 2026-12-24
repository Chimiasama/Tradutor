import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  Camera,
  FolderUp,
  GripVertical,
  ImageOff,
  ImagePlus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { createSampleJapaneseMangaFile } from "../lib/canvasExport";
import {
  formatFileSize,
  isSupportedImageFile,
  sortImageFilesNaturally,
} from "../lib/documentEngine";
import type { MangaReadingDirection } from "../types/translation";

export interface QueuedMangaPage {
  id: string;
  file: File;
  previewUrl: string;
  illustrationOnly?: boolean;
}

interface MangaBatchImporterProps {
  taskTitle: string;
  onTaskTitleChange: (title: string) => void;
  readingDirection: MangaReadingDirection;
  onReadingDirectionChange: (dir: MangaReadingDirection) => void;
  pages: QueuedMangaPage[];
  onPagesChange: React.Dispatch<React.SetStateAction<QueuedMangaPage[]>>;
}

export const MangaBatchImporter: React.FC<MangaBatchImporterProps> = ({
  taskTitle,
  onTaskTitleChange,
  readingDirection,
  onReadingDirectionChange,
  pages,
  onPagesChange,
}) => {
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragTargetIndex, setDragTargetIndex] = useState<number | null>(null);

  // Enable directory selection attribute without TS DOM noise
  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute("webkitdirectory", "");
      folderInputRef.current.setAttribute("directory", "");
    }
  }, []);

  const totalSize = useMemo(
    () => pages.reduce((sum, p) => sum + p.file.size, 0),
    [pages]
  );

  const appendFiles = (incoming: File[], suggestedTitle?: string) => {
    const validImages = incoming.filter(isSupportedImageFile);
    if (validImages.length === 0) return;

    const sortedIncoming = sortImageFilesNaturally(validImages);
    const newEntries: QueuedMangaPage[] = sortedIncoming.map((file, idx) => ({
      id: `mimg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));

    onPagesChange((prev) => [...prev, ...newEntries]);

    if (!taskTitle.trim()) {
      const firstName = sortedIncoming[0].name.replace(/\.[^.]+$/, "");
      onTaskTitleChange(
        suggestedTitle ?? (sortedIncoming.length > 1 ? `Mangá — ${firstName} (${sortedIncoming.length} pág.)` : firstName)
      );
    }
  };

  const handleDropZone = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length > 0) appendFiles(dropped);
  };

  const handleSortNaturally = () => {
    onPagesChange((prev) => {
      const fileToEntry = new Map<File, QueuedMangaPage>();
      prev.forEach((p) => fileToEntry.set(p.file, p));
      const sorted = sortImageFilesNaturally(prev.map((p) => p.file));
      return sorted.map((f) => fileToEntry.get(f)!).filter(Boolean);
    });
  };

  const handleReverseOrder = () => {
    onPagesChange((prev) => [...prev].reverse());
  };

  const handleClearAll = () => {
    pages.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    onPagesChange([]);
  };

  const handleRemovePage = (id: string) => {
    onPagesChange((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  const handleToggleIllustrationOnly = (id: string) => {
    onPagesChange((prev) =>
      prev.map((p) => (p.id === id ? { ...p, illustrationOnly: !p.illustrationOnly } : p))
    );
  };

  const handleMovePage = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= pages.length || fromIndex === toIndex) return;
    onPagesChange((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const handleAddSamplePage = async () => {
    const sample = await createSampleJapaneseMangaFile();
    const renamed = new File(
      [sample],
      `manga_pagina_${String(pages.length + 1).padStart(2, "0")}.png`,
      { type: "image/png" }
    );
    appendFiles([renamed]);
  };

  return (
    <div className="space-y-5">
      {/* Task Title & Reading Direction */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <label className="mb-1 block text-xs font-medium text-slate-700">
            Nome da tarefa / capítulo único
          </label>
          <input
            type="text"
            value={taskTitle}
            onChange={(e) => onTaskTitleChange(e.target.value)}
            placeholder="Ex: Capítulo 12 — Mangá Escaneado"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none"
          />
        </div>

        <div className="lg:col-span-7">
          <span className="mb-1 block text-xs font-medium text-slate-700">
            Ordem de leitura dos quadros e balões em cada página
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onReadingDirectionChange("rtl_manga")}
              className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                readingDirection === "rtl_manga"
                  ? "border-indigo-600 bg-indigo-50 text-indigo-900 font-medium"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span>Mangá Tradicional (Direita → Esquerda)</span>
              <span className="font-mono text-[11px] opacity-75">RTL</span>
            </button>
            <button
              type="button"
              onClick={() => onReadingDirectionChange("ltr_comic")}
              className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                readingDirection === "ltr_comic"
                  ? "border-indigo-600 bg-indigo-50 text-indigo-900 font-medium"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span>Webtoon / Manhwa / HQ (Esquerda → Direita)</span>
              <span className="font-mono text-[11px] opacity-75">LTR</span>
            </button>
          </div>
        </div>
      </div>

      {/* Multi-Image & Folder Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOver(true);
        }}
        onDragLeave={() => setIsDraggingOver(false)}
        onDrop={handleDropZone}
        className={`rounded-xl border-2 border-dashed px-6 py-7 text-center transition-colors ${
          isDraggingOver
            ? "border-indigo-600 bg-indigo-50/50"
            : "border-slate-300 bg-slate-50/60"
        }`}
      >
        <p className="text-sm font-medium text-slate-900">
          Fotografe as páginas ou selecione imagens já salvas.
        </p>
        <p className="mt-1 text-xs text-slate-500">
          As imagens serão importadas na ordem mostrada abaixo.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          <label className="relative inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 focus-within:ring-2 focus-within:ring-indigo-600 focus-within:ring-offset-2">
            <Camera className="h-4 w-4" />
            <span>Fotografar página</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              onChange={(event) => {
                const input = event.currentTarget;
                const photo = input.files?.[0];
                if (photo) {
                  const extension = photo.name.match(/\.[a-z0-9]+$/i)?.[0] ?? ".jpg";
                  const name = `foto-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${extension}`;
                  appendFiles([new File([photo], name, { type: photo.type })], "Mangá fotografado");
                }
                input.value = "";
              }}
            />
          </label>

          <label className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap">
            <ImagePlus className="h-4 w-4" />
            <span>{pages.length > 0 ? "Adicionar mais páginas" : "Selecionar imagens"}</span>
            <input
              type="file"
              multiple
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const list = Array.from(e.target.files || []);
                if (list.length > 0) appendFiles(list);
                e.target.value = "";
              }}
            />
          </label>

          <label className="cursor-pointer inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap">
            <FolderUp className="h-4 w-4" />
            <span>Importar pasta inteira</span>
            <input
              ref={folderInputRef}
              type="file"
              multiple
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const list = Array.from(e.target.files || []);
                if (list.length > 0) appendFiles(list);
                e.target.value = "";
              }}
            />
          </label>

          <button
            type="button"
            onClick={handleAddSamplePage}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
            <span>Adicionar página de exemplo</span>
          </button>
        </div>
      </div>

      {/* Sequence Preview & Reorder Grid */}
      {pages.length > 0 && (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="text-xs text-slate-600">
              <span className="font-semibold text-slate-900 font-mono tabular-nums">
                {pages.length} {pages.length === 1 ? "página" : "páginas"}
              </span>{" "}
              na sequência ·{" "}
              <span className="font-mono tabular-nums">{formatFileSize(totalSize)}</span> ·{" "}
              <span>
                Leitura:{" "}
                {readingDirection === "rtl_manga"
                  ? "Direita → Esquerda"
                  : "Esquerda → Direita"}
              </span>
            </div>

            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSortNaturally}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                <ArrowDownUp className="h-3.5 w-3.5" />
                <span>Ordenar por nome (1, 2, 10)</span>
              </button>
              <button
                type="button"
                onClick={handleReverseOrder}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
              >
                Inverter ordem
              </button>
              <button
                type="button"
                onClick={handleClearAll}
                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Limpar</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 max-h-[380px] overflow-y-auto pr-1">
            {pages.map((item, idx) => {
              const isDropTarget = dragTargetIndex === idx && draggedIndex !== idx;
              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={() => setDraggedIndex(idx)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragTargetIndex(idx);
                  }}
                  onDragLeave={() => {
                    if (dragTargetIndex === idx) setDragTargetIndex(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (draggedIndex !== null) {
                      handleMovePage(draggedIndex, idx);
                    }
                    setDraggedIndex(null);
                    setDragTargetIndex(null);
                  }}
                  onDragEnd={() => {
                    setDraggedIndex(null);
                    setDragTargetIndex(null);
                  }}
                  className={`group flex flex-col overflow-hidden rounded-lg border bg-white transition-all ${
                    isDropTarget
                      ? "border-indigo-600 ring-2 ring-indigo-600/30"
                      : "border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-2 py-1.5">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold font-mono tabular-nums text-slate-800">
                      <GripVertical className="h-3 w-3 text-slate-400 cursor-grab" />
                      Pág. {String(idx + 1).padStart(2, "0")}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemovePage(item.id)}
                      className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={`Remover página ${idx + 1}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="relative aspect-[3/4] w-full overflow-hidden bg-slate-100">
                    <img
                      src={item.previewUrl}
                      alt={item.file.name}
                      referrerPolicy="no-referrer"
                      className={`h-full w-full object-cover transition-opacity ${
                        item.illustrationOnly ? "opacity-75" : ""
                      }`}
                    />
                    {item.illustrationOnly && (
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-slate-900/80 px-2 py-1 text-center text-[10px] font-medium text-white">
                        Só desenho (sem tradução)
                      </div>
                    )}
                  </div>

                  <div className="space-y-1 border-t border-slate-100 px-2 py-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className="truncate text-[11px] text-slate-600"
                        title={item.file.name}
                      >
                        {item.file.name}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMovePage(idx, idx - 1)}
                          className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                          aria-label={`Mover página ${idx + 1} para antes`}
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === pages.length - 1}
                          onClick={() => handleMovePage(idx, idx + 1)}
                          className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                          aria-label={`Mover página ${idx + 1} para depois`}
                        >
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleToggleIllustrationOnly(item.id)}
                      className={`flex w-full items-center justify-center gap-1 rounded border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                        item.illustrationOnly
                          ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <ImageOff className="h-3 w-3" />
                      <span>{item.illustrationOnly ? "Permitir tradução" : "Só desenho"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
