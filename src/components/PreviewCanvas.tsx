import React, { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  Eye,
  Move,
  SplitSquareHorizontal,
  ZoomIn,
} from 'lucide-react';
import { formatBytes, type ImageItemState } from '../lib/imageProcessor';

export type PreviewMode = 'split' | 'loupe' | 'clean';

interface PreviewCanvasProps {
  item: ImageItemState;
  mode: PreviewMode;
  onModeChange: (mode: PreviewMode) => void;
  onUpdatePosition: (cx: number, cy: number) => void;
}

export const PreviewCanvas: React.FC<PreviewCanvasProps> = ({
  item,
  mode,
  onModeChange,
  onUpdatePosition,
}) => {
  const [splitPct, setSplitPct] = useState(50);
  const [loupeShowOriginal, setLoupeShowOriginal] = useState(false);
  const [loupeSplit, setLoupeSplit] = useState(true);
  const [showReticle, setShowReticle] = useState(true);

  const stageRef = useRef<HTMLDivElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const dragTypeRef = useRef<'split' | 'reticle' | null>(null);

  const { params, width, height } = item;

  // Compute tight square crop around watermark center for 4x Zoom Loupe
  const cropSize = Math.max(88, Math.min(260, Math.round(params.radius * 4.6)));
  const cropX0 = Math.max(0, Math.min(width - cropSize, Math.round(params.cx - cropSize / 2)));
  const cropY0 = Math.max(0, Math.min(height - cropSize, Math.round(params.cy - cropSize / 2)));
  const actualCropW = Math.min(cropSize, width - cropX0);
  const actualCropH = Math.min(cropSize, height - cropY0);

  // Render crisp pixelated 4x Zoom Loupe canvas directly from ImageData
  useEffect(() => {
    if (mode !== 'loupe') return;
    const canvas = loupeCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const displaySize = 420;
    canvas.width = displaySize;
    canvas.height = displaySize;
    ctx.imageSmoothingEnabled = false;

    const offBefore = document.createElement('canvas');
    offBefore.width = actualCropW;
    offBefore.height = actualCropH;
    const bCtx = offBefore.getContext('2d');
    if (!bCtx) return;
    bCtx.putImageData(
      item.sourceData,
      -cropX0,
      -cropY0,
      cropX0,
      cropY0,
      actualCropW,
      actualCropH,
    );

    const offAfter = document.createElement('canvas');
    offAfter.width = actualCropW;
    offAfter.height = actualCropH;
    const aCtx = offAfter.getContext('2d');
    if (!aCtx) return;
    const cleanData = item.cleanedData ?? item.sourceData;
    aCtx.putImageData(
      cleanData,
      -cropX0,
      -cropY0,
      cropX0,
      cropY0,
      actualCropW,
      actualCropH,
    );

    ctx.clearRect(0, 0, displaySize, displaySize);

    if (loupeSplit) {
      const splitPx = Math.round((splitPct / 100) * displaySize);
      // Left side: Before (Original)
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitPx, displaySize);
      ctx.clip();
      ctx.drawImage(offBefore, 0, 0, actualCropW, actualCropH, 0, 0, displaySize, displaySize);
      ctx.restore();

      // Right side: After (Cleaned)
      ctx.save();
      ctx.beginPath();
      ctx.rect(splitPx, 0, displaySize - splitPx, displaySize);
      ctx.clip();
      ctx.drawImage(offAfter, 0, 0, actualCropW, actualCropH, 0, 0, displaySize, displaySize);
      ctx.restore();
    } else {
      const src = loupeShowOriginal ? offBefore : offAfter;
      ctx.drawImage(src, 0, 0, actualCropW, actualCropH, 0, 0, displaySize, displaySize);
    }
  }, [
    mode,
    item.sourceData,
    item.cleanedData,
    cropX0,
    cropY0,
    actualCropW,
    actualCropH,
    loupeSplit,
    loupeShowOriginal,
    splitPct,
  ]);

  const handleStagePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    kind: 'split' | 'reticle',
  ) => {
    e.preventDefault();
    e.stopPropagation();
    dragTypeRef.current = kind;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragTypeRef.current || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    if (dragTypeRef.current === 'split') {
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(2, Math.min(98, pct)));
    } else if (dragTypeRef.current === 'reticle') {
      // Dragging reticle inside the loupe updates (cx, cy) relative to crop
      const relX = (e.clientX - rect.left) / rect.width;
      const relY = (e.clientY - rect.top) / rect.height;
      const nextCx = Math.max(8, Math.min(width - 8, cropX0 + relX * actualCropW));
      const nextCy = Math.max(8, Math.min(height - 8, cropY0 + relY * actualCropH));
      onUpdatePosition(
        Math.round(nextCx * 10) / 10,
        Math.round(nextCy * 10) / 10,
      );
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragTypeRef.current) {
      dragTypeRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const cleanedUrl = item.cleanedPreviewUrl || item.originalUrl;

  // Star reticle coordinates inside the 420x420 loupe
  const reticleLeftPct = ((params.cx - cropX0) / actualCropW) * 100;
  const reticleTopPct = ((params.cy - cropY0) / actualCropH) * 100;
  const reticleSizePct = ((params.radius * 2) / actualCropW) * 100;

  return (
    <section className="flex-1 min-w-0 flex flex-col bg-zinc-950/30">
      {/* Top Toolbar */}
      <div className="px-3 sm:px-4 py-2.5 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 bg-zinc-950/50">
        <div className="inline-flex rounded-lg bg-zinc-900 p-0.5 border border-zinc-800">
          <button
            type="button"
            onClick={() => onModeChange('split')}
            className={`inline-flex items-center gap-1.5 px-2 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              mode === 'split'
                ? 'bg-zinc-800 text-emerald-300 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <SplitSquareHorizontal className="w-3.5 h-3.5" />
            <span className="sm:hidden">So sánh</span>
            <span className="hidden sm:inline">So sánh Trước/Sau</span>
          </button>

          <button
            type="button"
            onClick={() => onModeChange('loupe')}
            className={`inline-flex items-center gap-1.5 px-2 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              mode === 'loupe'
                ? 'bg-zinc-800 text-emerald-300 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <ZoomIn className="w-3.5 h-3.5" />
            <span className="sm:hidden">Soi 4×</span>
            <span className="hidden sm:inline">Soi góc logo 4×</span>
          </button>

          <button
            type="button"
            onClick={() => onModeChange('clean')}
            className={`inline-flex items-center gap-1.5 px-2 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              mode === 'clean'
                ? 'bg-zinc-800 text-emerald-300 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Ảnh sạch</span>
          </button>
        </div>

        {mode === 'loupe' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setLoupeSplit((v) => !v)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                loupeSplit
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {loupeSplit ? 'Thanh chia: Bật' : 'Thanh chia: Tắt'}
            </button>

            {!loupeSplit && (
              <button
                type="button"
                onClick={() => setLoupeShowOriginal((v) => !v)}
                className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-zinc-900 border border-zinc-700 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                {loupeShowOriginal ? 'Đang xem: Ảnh gốc' : 'Đang xem: Đã xóa (Bấm đổi)'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowReticle((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                showReticle
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
              title="Hiện/ẩn khung tâm logo để kéo chỉnh trực tiếp"
            >
              <Crosshair className="w-3 h-3" />
              <span>Khung tâm</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Stage */}
      <div className="flex-1 min-h-[320px] max-h-[62dvh] lg:min-h-0 lg:max-h-none p-3 sm:p-4 flex items-center justify-center bg-checker overflow-hidden relative">
        {mode === 'split' && (
          <div
            ref={stageRef}
            onPointerDown={(e) => handleStagePointerDown(e, 'split')}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerUp}
            className="relative max-w-full max-h-[56dvh] lg:max-h-full select-none touch-none cursor-ew-resize rounded-xl overflow-hidden shadow-2xl border border-zinc-800"
            style={{ aspectRatio: `${width} / ${height}` }}
          >
            {/* Base layer: Cleaned */}
            <img
              src={cleanedUrl}
              alt="Ảnh sau khi xóa"
              draggable={false}
              className="w-full h-full object-contain block pointer-events-none"
            />

            {/* Top clipped layer: Original */}
            <div
              className="absolute inset-0 overflow-hidden pointer-events-none"
              style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
            >
              <img
                src={item.originalUrl}
                alt="Ảnh gốc"
                draggable={false}
                className="w-full h-full object-contain block"
              />
            </div>

            {/* Badges */}
            <span className="absolute top-3 left-3 px-2 py-0.5 rounded bg-zinc-950/80 border border-zinc-700/80 text-[10px] font-semibold text-zinc-200 pointer-events-none">
              GỐC (CÓ LOGO)
            </span>
            <span className="absolute top-3 right-3 px-2 py-0.5 rounded bg-emerald-950/85 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300 pointer-events-none">
              SẠCH
            </span>

            {/* Vertical Divider */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.8)] pointer-events-none"
              style={{ left: `${splitPct}%` }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-zinc-950 border-2 border-emerald-400 flex items-center justify-center shadow-lg">
                <SplitSquareHorizontal className="w-3.5 h-3.5 text-emerald-300" />
              </div>
            </div>
          </div>
        )}

        {mode === 'clean' && (
          <div className="relative max-w-full max-h-full rounded-xl overflow-hidden shadow-2xl border border-zinc-800">
            <img
              src={cleanedUrl}
              alt="Ảnh sạch"
              className="max-w-full max-h-[calc(100vh-14rem)] object-contain block"
            />
            <span className="absolute top-3 right-3 px-2.5 py-0.5 rounded bg-emerald-950/85 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300">
              ĐÃ XỬ LÝ SẠCH
            </span>
          </div>
        )}

        {mode === 'loupe' && (
          <div className="flex flex-col items-center gap-3">
            <div
              ref={stageRef}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerUp}
              onPointerDown={(e) => {
                if (loupeSplit) handleStagePointerDown(e, 'split');
              }}
              className={`relative w-[min(86vw,340px)] h-[min(86vw,340px)] sm:w-[420px] sm:h-[420px] rounded-2xl overflow-hidden border border-zinc-700 shadow-2xl select-none touch-none ${
                loupeSplit ? 'cursor-ew-resize' : ''
              }`}
            >
              <canvas
                ref={loupeCanvasRef}
                className="w-full h-full block"
                style={{ imageRendering: 'pixelated' }}
              />

              {loupeSplit && (
                <>
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-zinc-950/80 border border-zinc-700 text-[10px] font-semibold text-zinc-200 pointer-events-none">
                    GỐC
                  </span>
                  <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-emerald-950/85 border border-emerald-500/40 text-[10px] font-semibold text-emerald-300 pointer-events-none">
                    ĐÃ XÓA
                  </span>
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-emerald-400 pointer-events-none"
                    style={{ left: `${splitPct}%` }}
                  >
                    <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-zinc-950 border-2 border-emerald-400 flex items-center justify-center">
                      <SplitSquareHorizontal className="w-3 h-3 text-emerald-300" />
                    </div>
                  </div>
                </>
              )}

              {/* Draggable reticle over the watermark center */}
              {showReticle && (
                <div
                  onPointerDown={(e) => handleStagePointerDown(e, 'reticle')}
                  onPointerCancel={handleStagePointerUp}
                  title="Kéo để chỉnh lại tâm logo (X, Y)"
                  className="absolute -translate-x-1/2 -translate-y-1/2 border border-dashed border-cyan-400/80 rounded-lg cursor-move touch-none flex items-center justify-center hover:border-cyan-300 hover:bg-cyan-400/5 transition-colors"
                  style={{
                    left: `${reticleLeftPct}%`,
                    top: `${reticleTopPct}%`,
                    width: `${reticleSizePct}%`,
                    height: `${reticleSizePct}%`,
                  }}
                >
                  <div className="w-5 h-5 rounded-full bg-zinc-950/80 border border-cyan-400 flex items-center justify-center shadow">
                    <Move className="w-2.5 h-2.5 text-cyan-300" />
                  </div>
                </div>
              )}
            </div>

            <p className="text-[11px] text-zinc-400 text-center">
              Phóng to vùng góc logo ({actualCropW}×{actualCropH} px) • Kéo tâm màu xanh để tinh chỉnh vị trí nếu lệch
            </p>
          </div>
        )}
      </div>

      {/* Bottom Telemetry Strip */}
      <div className="px-4 py-2 border-t border-zinc-800/80 bg-zinc-950/70 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-mono text-zinc-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            Kích thước: <strong className="text-zinc-200">{width}×{height}</strong>
          </span>
          <span>•</span>
          <span>
            Chế độ:{' '}
            <strong className="text-emerald-300">
              {item.presetId === 'auto'
                ? `${item.detection.presetLabel} (${item.detection.confidence}%)`
                : item.presetId}
            </strong>
          </span>
          <span>•</span>
          <span>
            Tâm ({params.cx.toFixed(1)}, {params.cy.toFixed(1)}) R={params.radius.toFixed(1)} α=
            {Math.round(params.alpha * 100)}% viền={params.edgeExpand.toFixed(1)}px
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span>
            Xử lý: <strong className="text-zinc-200">{item.processTimeMs} ms</strong>
          </span>
          <span>•</span>
          <span>
            Dung lượng:{' '}
            <strong className="text-zinc-200">{formatBytes(item.file.size)}</strong>
            {item.cleanedBlob && (
              <>
                {' → '}
                <strong className="text-emerald-300">
                  {formatBytes(item.cleanedBlob.size)}
                </strong>
              </>
            )}
          </span>
        </div>
      </div>
    </section>
  );
};
