import { useRef, useState, type PointerEvent } from "react";
import type { TranslatedSegment } from "../types/translation";

type Point = { x: number; y: number };
type Box = NonNullable<TranslatedSegment["box2d"]>;

function boxBetween(first: Point, second: Point): Box {
  return [
    Math.min(first.y, second.y), Math.min(first.x, second.x),
    Math.max(first.y, second.y), Math.max(first.x, second.x),
  ];
}

function pointerPosition(event: PointerEvent<HTMLDivElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  const normalize = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 1000);
  return {
    x: normalize((event.clientX - bounds.left) / bounds.width),
    y: normalize((event.clientY - bounds.top) / bounds.height),
  };
}

export function PageRegionPicker({ image, pageNumber, onApply, onClose }: {
  image: string;
  pageNumber: number;
  onApply: (box: Box) => Promise<void>;
  onClose: () => void;
}) {
  const start = useRef<Point | null>(null);
  const [box, setBox] = useState<Box>();
  const valid = box && box[2] - box[0] >= 10 && box[3] - box[1] >= 10;

  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-2">
      <p className="text-sm text-slate-700">Arraste sobre a imagem ou informe os limites abaixo.</p>
      <div
        className="relative cursor-crosshair touch-none select-none"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = pointerPosition(event);
          setBox(boxBetween(start.current, start.current));
        }}
        onPointerMove={(event) => {
          if (start.current) setBox(boxBetween(start.current, pointerPosition(event)));
        }}
        onPointerUp={(event) => {
          if (start.current) setBox(boxBetween(start.current, pointerPosition(event)));
          start.current = null;
        }}
        onPointerCancel={() => { start.current = null; }}
      >
        <img src={image} alt={`Página ${pageNumber}`} draggable={false} className="block w-full" />
        {box && (
          <span
            className="pointer-events-none absolute border-2 border-indigo-600 bg-indigo-300/25"
            style={{
              top: `${box[0] / 10}%`, left: `${box[1] / 10}%`,
              height: `${(box[2] - box[0]) / 10}%`, width: `${(box[3] - box[1]) / 10}%`,
            }}
          />
        )}
      </div>
      <div className="grid grid-cols-2 gap-1 text-xs">
        {["Topo (%)", "Esquerda (%)", "Base (%)", "Direita (%)"].map((label, index) => (
          <label key={label}>
            {label}
            <input
              type="number"
              min={0}
              max={100}
              value={(box?.[index] ?? 0) / 10}
              onChange={(event) => {
                const value = Math.max(0, Math.min(100, Number(event.target.value)));
                const next: Box = box ? [...box] : [0, 0, 0, 0];
                next[index] = Math.round(value * 10);
                setBox(next);
              }}
              className="block w-full rounded border border-slate-300 p-1"
            />
          </label>
        ))}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!valid}
          onClick={() => { if (valid) void onApply(box); }}
          className="rounded bg-indigo-600 px-2 py-1 text-sm text-white disabled:opacity-50"
        >
          Salvar região
        </button>
        <button type="button" className="text-sm text-slate-600" onClick={onClose}>Fechar marcação</button>
      </div>
    </div>
  );
}
