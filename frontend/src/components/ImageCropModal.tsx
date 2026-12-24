import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Move,
  RotateCcw,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface ImageCropModalProps {
  file: File | null;
  title?: string;
  shape?: 'circle' | 'square';
  outputSize?: number;
  maxBytes?: number;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (compressedDataUrl: string, info: { originalBytes: number; compressedBytes: number }) => Promise<void> | void;
}

const VIEWPORT_SIZE = 288;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function dataUrlByteSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return dataUrl.length;
  const b64Len = dataUrl.length - comma - 1;
  return Math.floor((b64Len * 3) / 4);
}

/**
 * Render the cropped, zoomed & rotated image onto an offscreen canvas and
 * adaptively compress as JPEG until cleanly under `maxBytes`.
 */
function renderCompressedCrop(
  img: HTMLImageElement,
  panX: number,
  panY: number,
  zoom: number,
  rotationDeg: number,
  outputSize: number,
  maxBytes: number,
): { dataUrl: string; bytes: number; quality: number } {
  const canvas = document.createElement('canvas');
  canvas.width = outputSize;
  canvas.height = outputSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas indisponível.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, outputSize, outputSize);

  const rotRad = (rotationDeg * Math.PI) / 180;
  const isOddRot = Math.abs(rotationDeg) % 180 === 90;
  const effW = isOddRot ? img.naturalHeight : img.naturalWidth;
  const effH = isOddRot ? img.naturalWidth : img.naturalHeight;
  const baseScale = VIEWPORT_SIZE / Math.min(effW, effH);
  const ratio = outputSize / VIEWPORT_SIZE;

  ctx.save();
  ctx.translate(outputSize / 2 + panX * ratio, outputSize / 2 + panY * ratio);
  ctx.rotate(rotRad);
  const finalScale = baseScale * zoom * ratio;
  ctx.scale(finalScale, finalScale);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx.restore();

  const qualities = [0.86, 0.78, 0.7, 0.62, 0.54, 0.46];
  let bestUrl = '';
  let bestBytes = Infinity;
  let bestQ = 0.86;

  for (const q of qualities) {
    const url = canvas.toDataURL('image/jpeg', q);
    const bytes = dataUrlByteSize(url);
    bestUrl = url;
    bestBytes = bytes;
    bestQ = q;
    if (bytes <= maxBytes) break;
  }

  return { dataUrl: bestUrl, bytes: bestBytes, quality: bestQ };
}

export const ImageCropModal: React.FC<ImageCropModalProps> = ({
  file,
  title = 'Editar foto',
  shape = 'circle',
  outputSize = 256,
  maxBytes = 48 * 1024,
  confirmLabel = 'Aplicar foto',
  onClose,
  onConfirm,
}) => {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [imgSrc, setImgSrc] = useState<string>('');
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const [estimatedBytes, setEstimatedBytes] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const dragStartRef = useRef<{ px: number; py: number; startX: number; startY: number } | null>(null);

  // Load selected file into HTMLImageElement
  useEffect(() => {
    if (!file) {
      setImgEl(null);
      setImgSrc('');
      return;
    }
    setLoadErr(null);
    setSubmitErr(null);
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setEstimatedBytes(null);

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setImgEl(img);
      setImgSrc(objectUrl);
    };
    img.onerror = () => {
      setLoadErr('Não foi possível abrir esta imagem. Escolha um arquivo PNG, JPEG ou WebP válido.');
      URL.revokeObjectURL(objectUrl);
    };
    img.src = objectUrl;

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  const clampPan = useCallback(
    (nextX: number, nextY: number, z: number, rot: number, img: HTMLImageElement | null) => {
      if (!img) return { x: 0, y: 0 };
      const isOddRot = Math.abs(rot) % 180 === 90;
      const effW = isOddRot ? img.naturalHeight : img.naturalWidth;
      const effH = isOddRot ? img.naturalWidth : img.naturalHeight;
      const baseScale = VIEWPORT_SIZE / Math.min(effW, effH);
      const dispW = effW * baseScale * z;
      const dispH = effH * baseScale * z;
      const maxX = Math.max(0, (dispW - VIEWPORT_SIZE) / 2);
      const maxY = Math.max(0, (dispH - VIEWPORT_SIZE) / 2);
      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [],
  );

  // Re-estimate compressed byte size smoothly whenever framing settles
  useEffect(() => {
    if (!imgEl) return;
    const timer = window.setTimeout(() => {
      try {
        const res = renderCompressedCrop(imgEl, pan.x, pan.y, zoom, rotation, outputSize, maxBytes);
        setEstimatedBytes(res.bytes);
      } catch {
        setEstimatedBytes(null);
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [imgEl, pan.x, pan.y, zoom, rotation, outputSize, maxBytes]);

  if (!file) return null;

  const isOddRot = Math.abs(rotation) % 180 === 90;
  const effW = imgEl ? (isOddRot ? imgEl.naturalHeight : imgEl.naturalWidth) : 1;
  const effH = imgEl ? (isOddRot ? imgEl.naturalWidth : imgEl.naturalHeight) : 1;
  const baseScale = imgEl ? VIEWPORT_SIZE / Math.min(effW, effH) : 1;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!imgEl) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = {
      px: e.clientX,
      py: e.clientY,
      startX: pan.x,
      startY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || !imgEl) return;
    const dx = e.clientX - dragStartRef.current.px;
    const dy = e.clientY - dragStartRef.current.py;
    setPan(clampPan(dragStartRef.current.startX + dx, dragStartRef.current.startY + dy, zoom, rotation, imgEl));
  };

  const handlePointerUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const handleZoomChange = (nextZoom: number) => {
    const clamped = Math.max(1, Math.min(3.5, Number(nextZoom.toFixed(2))));
    setZoom(clamped);
    setPan((prev) => clampPan(prev.x, prev.y, clamped, rotation, imgEl));
  };

  const handleRotate = () => {
    const nextRot = (rotation + 90) % 360;
    setRotation(nextRot);
    setPan((prev) => clampPan(prev.x, prev.y, zoom, nextRot, imgEl));
  };

  const handleReset = () => {
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
  };

  const handleConfirm = async () => {
    if (!imgEl) return;
    setSubmitting(true);
    setSubmitErr(null);
    try {
      const { dataUrl, bytes } = renderCompressedCrop(
        imgEl,
        pan.x,
        pan.y,
        zoom,
        rotation,
        outputSize,
        maxBytes,
      );
      await onConfirm(dataUrl, {
        originalBytes: file.size,
        compressedBytes: bytes,
      });
    } catch (err) {
      setSubmitErr(err instanceof Error ? err.message : 'Erro ao comprimir ou enviar imagem.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">{title}</h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Arraste para enquadrar, dê zoom e comprima antes do envio.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {loadErr ? (
            <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 p-4 text-xs text-rose-300">
              {loadErr}
            </div>
          ) : (
            <>
              {/* Interactive Square / Circle Crop Viewport */}
              <div className="flex justify-center">
                <div
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  onWheel={(e) => {
                    e.preventDefault();
                    const delta = e.deltaY < 0 ? 0.12 : -0.12;
                    handleZoomChange(zoom + delta);
                  }}
                  style={{ width: VIEWPORT_SIZE, height: VIEWPORT_SIZE }}
                  className={`relative overflow-hidden bg-[#09090b] border border-white/[0.12] select-none touch-none ${
                    dragging ? 'cursor-grabbing' : 'cursor-grab'
                  } ${shape === 'circle' ? 'rounded-xl' : 'rounded-lg'}`}
                >
                  {imgEl && imgSrc && (
                    <img
                      src={imgSrc}
                      alt="Prévia de recorte"
                      draggable={false}
                      style={{
                        position: 'absolute',
                        left: '50%',
                        top: '50%',
                        width: imgEl.naturalWidth,
                        height: imgEl.naturalHeight,
                        maxWidth: 'none',
                        transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) rotate(${rotation}deg) scale(${baseScale * zoom})`,
                        transformOrigin: 'center center',
                        pointerEvents: 'none',
                      }}
                    />
                  )}

                  {/* Framing Mask Overlay */}
                  {shape === 'circle' ? (
                    <div
                      className="pointer-events-none absolute inset-0"
                      style={{
                        boxShadow: 'inset 0 0 0 999px rgba(9, 9, 11, 0.58)',
                        borderRadius: '9999px',
                        border: '1.5px solid rgba(255, 255, 255, 0.72)',
                      }}
                    />
                  ) : (
                    <div className="pointer-events-none absolute inset-0 border border-white/40">
                      {/* Subtle rule-of-thirds grid */}
                      <div className="absolute inset-x-0 top-1/3 h-px bg-white/15" />
                      <div className="absolute inset-x-0 top-2/3 h-px bg-white/15" />
                      <div className="absolute inset-y-0 left-1/3 w-px bg-white/15" />
                      <div className="absolute inset-y-0 left-2/3 w-px bg-white/15" />
                    </div>
                  )}

                  {/* Drag Hint Pill */}
                  <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-black/70 backdrop-blur-sm border border-white/10 text-[10px] text-zinc-300 inline-flex items-center gap-1">
                    <Move className="w-2.5 h-2.5" />
                    Arraste ou use scroll
                  </div>
                </div>
              </div>

              {/* Zoom + Rotate Controls */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleZoomChange(zoom - 0.15)}
                    className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300"
                    title="Diminuir zoom"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="range"
                    min={1}
                    max={3.5}
                    step={0.02}
                    value={zoom}
                    onChange={(e) => handleZoomChange(parseFloat(e.target.value))}
                    className="flex-1 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => handleZoomChange(zoom + 0.15)}
                    className="p-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-zinc-300"
                    title="Aumentar zoom"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-[11px] text-zinc-400 w-10 text-right">
                    {zoom.toFixed(1)}×
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleRotate}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-200 transition"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      Girar 90°
                    </button>
                    <button
                      type="button"
                      onClick={handleReset}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#18181c] hover:bg-[#222228] border border-white/[0.08] text-[11px] text-zinc-400 hover:text-zinc-100 transition"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Resetar
                    </button>
                  </div>

                  {/* Live Client-Side Compression Stats */}
                  <div className="text-[10px] font-mono text-zinc-400 text-right">
                    <span>{formatBytes(file.size)}</span>
                    <span className="text-zinc-600 mx-1">→</span>
                    <span className="text-emerald-400 font-semibold">
                      {estimatedBytes ? formatBytes(estimatedBytes) : '...'}
                    </span>
                    <span className="text-zinc-500 ml-1">({outputSize}px)</span>
                  </div>
                </div>
              </div>
            </>
          )}

          {submitErr && (
            <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-300">
              {submitErr}
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="px-3.5 py-2 rounded-md text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={submitting || !imgEl || Boolean(loadErr)}
              onClick={() => void handleConfirm()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#ff4d2e] hover:bg-[#ff5e42] text-white text-xs font-semibold transition disabled:opacity-45"
            >
              {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              {submitting ? 'Comprimindo e enviando...' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
