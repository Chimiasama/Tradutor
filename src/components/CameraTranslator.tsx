import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  Download,
  FolderDown,
  ImagePlus,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ScanLine,
  Sparkles,
  SwitchCamera,
  VideoOff,
} from "lucide-react";
import { createSampleJapaneseMangaFile, renderTranslatedImageOverlay } from "../lib/canvasExport";
import { fileToOptimizedJpegDataUrl } from "../lib/documentEngine";
import { exportCapturedPhotosZip } from "../lib/exportEngine";
import {
  getLanguageLabel,
  SOURCE_LANGUAGE_OPTIONS,
  TARGET_LANGUAGES,
  type DetectedLanguageInfo,
  type LanguageCode,
  type TranslatedSegment,
  type WordBankEntry,
  type WordOccurrence,
} from "../types/translation";

interface CameraTranslatorProps {
  wordBank: WordBankEntry[];
  onInspectTerm: (payload: {
    term: string;
    initialTranslation?: string;
    contextSentence: string;
    sourceLanguage: string;
    targetLanguage: string;
    occurrence: WordOccurrence;
  }) => void;
}

export const CameraTranslator: React.FC<CameraTranslatorProps> = ({
  wordBank,
  onInspectTerm,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [sourceLanguage, setSourceLanguage] = useState<LanguageCode>("auto");
  const [targetLanguage, setTargetLanguage] = useState<Exclude<LanguageCode, "auto">>("pt");
  const [sceneMode, setSceneMode] = useState<"camera" | "manga">("manga");

  const [liveAutoScan, setLiveAutoScan] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isCapturingPhoto, setIsCapturingPhoto] = useState(false);

  const [liveSegments, setLiveSegments] = useState<TranslatedSegment[]>([]);
  const [detectedLanguage, setDetectedLanguage] = useState<DetectedLanguageInfo | null>(null);
  const [capturedTranslatedDataUrl, setCapturedTranslatedDataUrl] = useState<string | null>(null);
  const [capturedRawDataUrl, setCapturedRawDataUrl] = useState<string | null>(null);
  const [capturedGallery, setCapturedGallery] = useState<
    Array<{ id: string; title: string; translatedDataUrl: string }>
  >([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    setLiveAutoScan(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(
    async (mode: "environment" | "user" = facingMode) => {
      setCameraError(null);
      setErrorMessage(null);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          "Este navegador não disponibilizou acesso à câmera. Você pode enviar uma foto ou testar com o mangá de exemplo abaixo."
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Permissão de câmera negada.";
        setCameraError(
          `Não foi possível ativar a câmera (${msg}). Você ainda pode enviar uma foto ou usar a captura de exemplo.`
        );
        setCameraActive(false);
      }
    },
    [facingMode]
  );

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const grabVideoFrameDataUrl = useCallback((): string | null => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) return null;

    const maxDim = 1400;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrl;
  }, []);

  const runImageTranslation = useCallback(
    async (
      dataUrl: string,
      overrideSource?: LanguageCode,
      bakeFinalPhoto = false
    ) => {
      setErrorMessage(null);
      const effectiveSource = overrideSource ?? sourceLanguage;

      const glossary = wordBank
        .filter((w) => w.targetLanguage === targetLanguage)
        .slice(0, 60)
        .map((w) => ({ sourceTerm: w.sourceTerm, targetTerm: w.targetTerm }));

      const res = await fetch("/api/translate/image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: dataUrl,
          mimeType: "image/jpeg",
          pageNumber: 1,
          mode: sceneMode,
          sourceLanguage: effectiveSource,
          targetLanguage,
          glossary,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Erro ao traduzir quadro da câmera.");
      }

      const detected = data.detectedLanguage as DetectedLanguageInfo;
      setDetectedLanguage(detected);

      const rawRegions = Array.isArray(data.regions) ? data.regions : [];
      const segments: TranslatedSegment[] = rawRegions.map(
        (r: {
          regionIndex: number;
          paragraphIndex: number;
          lineRange: string;
          readingOrder: number;
          regionType: string;
          box2d: [number, number, number, number];
          originalText: string;
          translatedText: string;
          keyTerms?: TranslatedSegment["keyTerms"];
        }) => ({
          id: `cam-${r.regionIndex}-${Date.now()}`,
          pageNumber: 1,
          paragraphIndex: r.paragraphIndex || r.regionIndex,
          lineRange: r.lineRange || "1",
          readingOrder: r.readingOrder,
          regionType: r.regionType,
          box2d: r.box2d,
          originalText: r.originalText,
          translatedText: r.translatedText,
          keyTerms: r.keyTerms || [],
        })
      );

      setLiveSegments(segments);

      if (bakeFinalPhoto) {
        setCapturedRawDataUrl(dataUrl);
        const composited = await renderTranslatedImageOverlay(dataUrl, segments);
        setCapturedTranslatedDataUrl(composited);
        setCapturedGallery((prev) => [
          {
            id: `photo-${Date.now()}`,
            title: `Captura ${prev.length + 1}`,
            translatedDataUrl: composited,
          },
          ...prev,
        ]);
      }
    },
    [sourceLanguage, targetLanguage, sceneMode, wordBank]
  );

  const handleScanFrameOnce = useCallback(async () => {
    if (isScanning || isCapturingPhoto) return;
    const frame = grabVideoFrameDataUrl();
    if (!frame) return;
    setIsScanning(true);
    try {
      await runImageTranslation(frame, undefined, false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Erro ao traduzir quadro.");
      setLiveAutoScan(false);
    } finally {
      setIsScanning(false);
    }
  }, [isScanning, isCapturingPhoto, grabVideoFrameDataUrl, runImageTranslation]);

  const handleCaptureTranslatedPhoto = async () => {
    if (isCapturingPhoto) return;
    const frame = grabVideoFrameDataUrl();
    if (!frame) return;
    setIsCapturingPhoto(true);
    setLiveAutoScan(false);
    try {
      await runImageTranslation(frame, undefined, true);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Erro ao capturar foto traduzida.");
    } finally {
      setIsCapturingPhoto(false);
    }
  };

  useEffect(() => {
    if (!liveAutoScan || !cameraActive) return;
    const timer = window.setInterval(() => {
      handleScanFrameOnce();
    }, 3200);
    return () => window.clearInterval(timer);
  }, [liveAutoScan, cameraActive, handleScanFrameOnce]);

  const handleUploadPhotoToCamera = async (file: File) => {
    setIsCapturingPhoto(true);
    setErrorMessage(null);
    try {
      const dataUrl = await fileToOptimizedJpegDataUrl(file, 1600, 0.88);
      await runImageTranslation(dataUrl, undefined, true);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Falha ao traduzir foto.");
    } finally {
      setIsCapturingPhoto(false);
    }
  };

  const handleTestSampleManga = async () => {
    const sample = await createSampleJapaneseMangaFile();
    setSceneMode("manga");
    await handleUploadPhotoToCamera(sample);
  };

  const handleConfirmDetectedLanguage = async (code: string) => {
    const normalized = code as LanguageCode;
    setSourceLanguage(normalized);
    if (capturedRawDataUrl) {
      setIsCapturingPhoto(true);
      try {
        await runImageTranslation(capturedRawDataUrl, normalized, true);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Falha ao retraduzir.");
      } finally {
        setIsCapturingPhoto(false);
      }
    }
  };

  const handleDownloadPhoto = () => {
    if (!capturedTranslatedDataUrl) return;
    const a = document.createElement("a");
    a.href = capturedTranslatedDataUrl;
    a.download = `foto-traduzida-${targetLanguage}.png`;
    a.click();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Câmera ao Vivo e Foto Traduzida
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Aponte para páginas de mangá, livros ou placas para traduzir em tempo real ou capture uma foto já com os textos traduzidos aplicados.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={sceneMode}
            onChange={(e) => setSceneMode(e.target.value as "camera" | "manga")}
            aria-label="Tipo de cena"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-600 focus:outline-none"
          >
            <option value="manga">Modo Mangá / Balões</option>
            <option value="camera">Modo Geral (Placas / Livros)</option>
          </select>

          <select
            value={sourceLanguage}
            onChange={(e) => setSourceLanguage(e.target.value as LanguageCode)}
            aria-label="Idioma de origem"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:border-indigo-600 focus:outline-none"
          >
            {SOURCE_LANGUAGE_OPTIONS.map((l) => (
              <option key={l.code} value={l.code}>
                Origem: {l.label}
              </option>
            ))}
          </select>

          <select
            value={targetLanguage}
            onChange={(e) => setTargetLanguage(e.target.value as Exclude<LanguageCode, "auto">)}
            aria-label="Idioma de destino"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-indigo-600 focus:outline-none"
          >
            {TARGET_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                Para: {l.label} ({l.nativeName})
              </option>
            ))}
          </select>
        </div>
      </div>

      {errorMessage && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMessage}
        </div>
      )}

      {detectedLanguage && detectedLanguage.needsConfirmation && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm text-amber-950">
            <span className="font-semibold">Confirmação de idioma: </span>
            Detectado{" "}
            <span className="font-medium">{detectedLanguage.name}</span> (
            <span className="font-mono tabular-nums">
              {Math.round(detectedLanguage.confidence * 100)}%
            </span>
            ). Se você souber o idioma exato, confirme para melhorar a precisão:
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleConfirmDetectedLanguage(detectedLanguage.code)}
              className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 whitespace-nowrap"
            >
              Confirmar {detectedLanguage.name}
            </button>
            {detectedLanguage.alternativeCandidates.slice(0, 2).map((cand) => (
              <button
                key={cand.code}
                type="button"
                onClick={() => handleConfirmDetectedLanguage(cand.code)}
                className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
              >
                Usar {cand.name} ({Math.round(cand.confidence * 100)}%)
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left: Viewfinder / Captured Translated Photo */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium text-slate-900">
                {capturedTranslatedDataUrl
                  ? "Foto Capturada com Tradução Aplicada"
                  : cameraActive
                  ? "Visor da Câmera ao Vivo"
                  : "Câmera Desligada"}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {capturedTranslatedDataUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setCapturedTranslatedDataUrl(null);
                      setCapturedRawDataUrl(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Voltar para câmera</span>
                  </button>
                )}

                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={() => startCamera(facingMode)}
                    className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 whitespace-nowrap"
                  >
                    <Camera className="h-4 w-4" />
                    <span>Ligar câmera</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const next = facingMode === "environment" ? "user" : "environment";
                        setFacingMode(next);
                        startCamera(next);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <SwitchCamera className="h-3.5 w-3.5" />
                      <span>Trocar câmera</span>
                    </button>
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <VideoOff className="h-3.5 w-3.5" />
                      <span>Desligar</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-950 flex items-center justify-center">
              {capturedTranslatedDataUrl ? (
                <img
                  src={capturedTranslatedDataUrl}
                  alt="Foto traduzida"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain bg-slate-900"
                />
              ) : (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className={`h-full w-full object-contain ${cameraActive ? "block" : "hidden"}`}
                  />

                  {/* Live translation overlays over camera feed */}
                  {cameraActive &&
                    liveSegments.map((seg) => {
                      if (!seg.box2d || seg.box2d.length < 4) return null;
                      const [ymin, xmin, ymax, xmax] = seg.box2d;
                      return (
                        <div
                          key={seg.id}
                          style={{
                            top: `${ymin / 10}%`,
                            left: `${xmin / 10}%`,
                            width: `${Math.max(10, (xmax - xmin) / 10)}%`,
                            minHeight: `${Math.max(5, (ymax - ymin) / 10)}%`,
                          }}
                          className="pointer-events-none absolute flex items-center justify-center rounded-md border border-slate-900/20 bg-white/92 px-1.5 py-1 text-center text-[11px] font-semibold leading-tight text-slate-900 shadow-sm"
                        >
                          {seg.translatedText}
                        </div>
                      );
                    })}

                  {!cameraActive && (
                    <div className="px-6 text-center space-y-4">
                      <p className="text-sm text-slate-300 max-w-sm mx-auto">
                        {cameraError ||
                          "Ative a câmera para traduzir páginas de mangá, livros ou placas ao vivo, ou carregue uma imagem diretamente."}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <label className="cursor-pointer inline-flex items-center gap-2 rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-slate-900 hover:bg-slate-100 whitespace-nowrap">
                          <ImagePlus className="h-4 w-4" />
                          <span>Enviar foto / página</span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleUploadPhotoToCamera(file);
                              e.target.value = "";
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={handleTestSampleManga}
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 whitespace-nowrap"
                        >
                          <Sparkles className="h-4 w-4 text-indigo-400" />
                          <span>Testar com Mangá (Japonês)</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {(isScanning || isCapturingPhoto) && (
                <div className="absolute bottom-3 left-3 inline-flex items-center gap-2 rounded-lg bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-white">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{isCapturingPhoto ? "Gerando foto traduzida..." : "Lendo e traduzindo..."}</span>
                </div>
              )}
            </div>

            {/* Camera Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {capturedTranslatedDataUrl ? (
                <div className="flex flex-wrap items-center gap-2 w-full justify-between">
                  <span className="text-xs text-slate-500">
                    {liveSegments.length} bloco(s) traduzido(s)
                    {detectedLanguage ? ` · Origem: ${detectedLanguage.name}` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={handleDownloadPhoto}
                    className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 whitespace-nowrap"
                  >
                    <Download className="h-4 w-4" />
                    <span>Baixar foto traduzida</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!cameraActive || isScanning}
                      onClick={handleScanFrameOnce}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                    >
                      <ScanLine className="h-4 w-4" />
                      <span>Ler quadro agora</span>
                    </button>

                    <button
                      type="button"
                      disabled={!cameraActive}
                      onClick={() => setLiveAutoScan((prev) => !prev)}
                      className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-40 whitespace-nowrap ${
                        liveAutoScan
                          ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                          : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {liveAutoScan ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                      <span>{liveAutoScan ? "Pausar leitura ao vivo" : "Leitura contínua"}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={!cameraActive || isCapturingPhoto}
                    onClick={handleCaptureTranslatedPhoto}
                    className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-40 whitespace-nowrap"
                  >
                    <Camera className="h-4 w-4" />
                    <span>Capturar foto já traduzida</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {capturedGallery.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-700">
                  Fotos traduzidas nesta sessão ({capturedGallery.length})
                </div>
                <button
                  type="button"
                  onClick={() => exportCapturedPhotosZip(capturedGallery)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <FolderDown className="h-3.5 w-3.5" />
                  <span>Baixar pasta (.zip)</span>
                </button>
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {capturedGallery.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setCapturedTranslatedDataUrl(item.translatedDataUrl)}
                    className="group relative h-20 w-24 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 hover:border-indigo-500"
                    title={item.title}
                  >
                    <img
                      src={item.translatedDataUrl}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Extracted segments + Word Bank confirmation */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Trechos Detectados na Imagem
              </h3>
              <p className="text-xs text-slate-500">
                Clique em qualquer termo para confirmar no Banco de Palavras
              </p>
            </div>
            {detectedLanguage && (
              <span className="text-xs font-mono tabular-nums text-slate-600">
                {getLanguageLabel(detectedLanguage.code)} ·{" "}
                {Math.round(detectedLanguage.confidence * 100)}%
              </span>
            )}
          </div>

          {liveSegments.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Os balões de mangá, textos e placas traduzidos aparecerão aqui na ordem de leitura.
            </div>
          ) : (
            <div className="space-y-3 max-h-[560px] overflow-y-auto pr-1">
              {liveSegments.map((seg) => (
                <div
                  key={seg.id}
                  className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between text-xs text-slate-500 font-mono tabular-nums">
                    <span>
                      Bloco {seg.readingOrder || seg.paragraphIndex} · Parág. {seg.paragraphIndex} · L.{" "}
                      {seg.lineRange}
                    </span>
                    <span>{seg.regionType || "texto"}</span>
                  </div>
                  <p className="text-xs text-slate-500">{seg.originalText}</p>
                  <p className="text-sm font-medium text-slate-900">{seg.translatedText}</p>

                  {seg.keyTerms && seg.keyTerms.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {seg.keyTerms.map((term, idx) => (
                        <button
                          key={`${seg.id}-t-${idx}`}
                          type="button"
                          onClick={() =>
                            onInspectTerm({
                              term: term.sourceTerm,
                              initialTranslation: term.translatedTerm,
                              contextSentence: seg.originalText,
                              sourceLanguage: detectedLanguage?.code || sourceLanguage,
                              targetLanguage,
                              occurrence: {
                                projectId: "camera-session",
                                projectTitle: "Captura de Câmera",
                                pageNumber: 1,
                                paragraphIndex: seg.paragraphIndex,
                                lineRange: seg.lineRange,
                                snippet: seg.originalText.slice(0, 120),
                              },
                            })
                          }
                          className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                            term.uncertain
                              ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                              : "border-slate-200 bg-white text-slate-700 hover:border-indigo-400 hover:text-indigo-700"
                          }`}
                        >
                          {term.sourceTerm} → {term.translatedTerm}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
