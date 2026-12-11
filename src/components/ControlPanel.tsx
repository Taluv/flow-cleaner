import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CopyCheck,
  Download,
  Info,
  RotateCcw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
} from 'lucide-react';
import {
  formatBytes,
  type ExportOptions,
  type ImageItemState,
  type OutputFormatOption,
} from '../lib/imageProcessor';
import {
  PRESET_LABELS,
  type WatermarkParams,
  type WatermarkPresetId,
} from '../lib/watermarkEngine';

interface ControlPanelProps {
  item: ImageItemState;
  exportOptions: ExportOptions;
  itemCount: number;
  canShareFile?: boolean;
  onToggleRemoveLogo: (enabled: boolean) => void;
  onChangePreset: (preset: WatermarkPresetId) => void;
  onChangeParams: (patch: Partial<WatermarkParams>) => void;
  onReDetect: () => void;
  onApplyParamsToAll: () => void;
  onToggleStripMetadata: (enabled: boolean) => void;
  onChangeExportOptions: (patch: Partial<ExportOptions>) => void;
  onDownloadCurrent: () => void;
  onShareCurrent?: () => void;
}

export const ControlPanel: React.FC<ControlPanelProps> = ({
  item,
  exportOptions,
  itemCount,
  canShareFile = false,
  onToggleRemoveLogo,
  onChangePreset,
  onChangeParams,
  onReDetect,
  onApplyParamsToAll,
  onToggleStripMetadata,
  onChangeExportOptions,
  onDownloadCurrent,
  onShareCurrent,
}) => {
  const [metaExpanded, setMetaExpanded] = useState(true);
  const [appliedFlash, setAppliedFlash] = useState(false);

  const { params, beforeMetadata, afterMetadata } = item;
  const beforeCount = beforeMetadata.sensitiveCount;
  const afterCount = afterMetadata?.sensitiveCount ?? 0;

  const handleApplyAll = () => {
    onApplyParamsToAll();
    setAppliedFlash(true);
    setTimeout(() => setAppliedFlash(false), 1800);
  };

  return (
    <aside className="w-full lg:w-88 shrink-0 border-t lg:border-t-0 lg:border-l border-zinc-800/80 bg-zinc-950/60 overflow-y-visible lg:overflow-y-auto p-3.5 space-y-3.5">
      {/* Card 1: Watermark Removal */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
              Xóa Logo Flow / Gemini
            </h2>
          </div>

          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              className="sr-only peer"
              checked={item.removeLogo}
              onChange={(e) => onToggleRemoveLogo(e.target.checked)}
            />
            <div className="w-9 h-5 bg-zinc-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500" />
          </label>
        </div>

        <div className={item.removeLogo ? 'space-y-3' : 'space-y-3 opacity-45 pointer-events-none'}>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">
              Kiểu logo &amp; vị trí
            </label>
            <select
              value={item.presetId}
              onChange={(e) => onChangePreset(e.target.value as WatermarkPresetId)}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            >
              {(Object.keys(PRESET_LABELS) as WatermarkPresetId[]).map((key) => (
                <option key={key} value={key}>
                  {PRESET_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2.5 pt-1 border-t border-zinc-800/70">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <Sliders className="w-3 h-3" />
                <span>Tinh chỉnh thủ công</span>
              </span>
              <button
                type="button"
                onClick={onReDetect}
                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Dò lại tự động</span>
              </button>
            </div>

            {/* X & Y */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-zinc-400">Tọa độ X</span>
                  <span className="font-mono text-zinc-200">{params.cx.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  className="studio-slider w-full"
                  min={Math.max(16, Math.round(item.width * 0.5))}
                  max={item.width - 12}
                  step={0.5}
                  value={params.cx}
                  onChange={(e) => onChangeParams({ cx: Number(e.target.value) })}
                />
              </div>

              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-zinc-400">Tọa độ Y</span>
                  <span className="font-mono text-zinc-200">{params.cy.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  className="studio-slider w-full"
                  min={Math.max(16, Math.round(item.height * 0.5))}
                  max={item.height - 12}
                  step={0.5}
                  value={params.cy}
                  onChange={(e) => onChangeParams({ cy: Number(e.target.value) })}
                />
              </div>
            </div>

            {/* Radius & Curve */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-zinc-400">Bán kính (R)</span>
                  <span className="font-mono text-zinc-200">{params.radius.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="studio-slider w-full"
                  min={10}
                  max={140}
                  step={0.25}
                  value={params.radius}
                  onChange={(e) => onChangeParams({ radius: Number(e.target.value) })}
                />
              </div>

              <div title="Điều chỉnh độ bo tròn đầu cánh sao (0.00 = Gemini nhọn, 0.34 = Google Flow 2K)">
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-zinc-400">Độ mở cánh sao</span>
                  <span className="font-mono text-zinc-200">{params.curveA.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="studio-slider w-full"
                  min={0}
                  max={0.45}
                  step={0.01}
                  value={params.curveA}
                  onChange={(e) => {
                    const nextA = Number(e.target.value);
                    onChangeParams({
                      curveA: nextA,
                      curveB: Math.max(0.2, Number((0.45 - 0.44 * nextA).toFixed(3))),
                    });
                  }}
                />
              </div>
            </div>

            <div>
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-zinc-400">Độ mờ logo (Alpha α)</span>
                <span className="font-mono text-emerald-300">
                  {Math.round(params.alpha * 100)}%
                </span>
              </div>
              <input
                type="range"
                className="studio-slider w-full"
                min={5}
                max={75}
                step={0.5}
                value={Math.round(params.alpha * 1000) / 10}
                onChange={(e) =>
                  onChangeParams({ alpha: Number(e.target.value) / 100 })
                }
              />
            </div>

            {/* Feather & Edge polish */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-zinc-400">Mềm viền (σ)</span>
                  <span className="font-mono text-zinc-200">{params.feather.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="studio-slider w-full"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={params.feather}
                  onChange={(e) => onChangeParams({ feather: Number(e.target.value) })}
                />
              </div>

              <div title="Mở rộng vùng làm sạch viền xung quanh logo (giữ nguyên nét ảnh, xóa sạch viền mờ JPEG)">
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-zinc-400">Mở rộng xóa viền</span>
                  <span className="font-mono text-zinc-200">
                    {params.edgeExpand.toFixed(1)} px
                  </span>
                </div>
                <input
                  type="range"
                  className="studio-slider w-full"
                  min={0}
                  max={6}
                  step={0.1}
                  value={params.edgeExpand}
                  onChange={(e) =>
                    onChangeParams({ edgeExpand: Number(e.target.value) })
                  }
                />
              </div>
            </div>
          </div>

          {itemCount > 1 && (
            <button
              type="button"
              onClick={handleApplyAll}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-950 hover:bg-zinc-800 border border-zinc-700/80 text-zinc-200 transition-colors cursor-pointer"
            >
              {appliedFlash ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Đã áp dụng cho tất cả!</span>
                </>
              ) : (
                <>
                  <CopyCheck className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Áp dụng thông số này cho tất cả ảnh</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Card 2: Metadata Inspector & Stripper */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {afterCount === 0 ? (
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-400" />
            )}
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
              Soi &amp; Xóa Metadata
            </h2>
          </div>

          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              className="sr-only peer"
              checked={item.stripMetadata}
              onChange={(e) => onToggleStripMetadata(e.target.checked)}
            />
            <div className="w-9 h-5 bg-zinc-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500" />
          </label>
        </div>

        <div className="flex items-center justify-between rounded-lg bg-zinc-950/80 border border-zinc-800/80 px-2.5 py-2 text-[11px]">
          <span className="text-zinc-400">
            Trước:{' '}
            <strong className={beforeCount > 0 ? 'text-amber-300' : 'text-zinc-200'}>
              {beforeCount} thẻ ẩn
            </strong>
          </span>
          <span className="text-zinc-600">→</span>
          <span className="text-zinc-400">
            Sau:{' '}
            <strong className={afterCount === 0 ? 'text-emerald-400' : 'text-amber-300'}>
              {afterCount} thẻ ({afterCount === 0 ? 'Sạch 100%' : 'Còn lại'})
            </strong>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setMetaExpanded((v) => !v)}
          className="w-full flex items-center justify-between text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer pt-0.5"
        >
          <span>
            Chi tiết phát hiện trong file gốc ({beforeMetadata.items.length} mục)
          </span>
          {metaExpanded ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
        </button>

        {metaExpanded && (
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {beforeMetadata.items.length === 0 ? (
              <p className="text-[11px] text-zinc-500 italic py-1">
                Không tìm thấy header metadata nào trong file gốc.
              </p>
            ) : (
              beforeMetadata.items.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                    m.isSensitive
                      ? 'bg-amber-500/5 border-amber-500/25'
                      : 'bg-zinc-950/60 border-zinc-800/80'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-medium truncate ${
                        m.isSensitive ? 'text-amber-300' : 'text-zinc-300'
                      }`}
                    >
                      {m.label}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                      {formatBytes(m.bytes)}
                    </span>
                  </div>
                  <p className="text-[10px] text-zinc-400 mt-0.5 break-words">
                    {m.summary}
                  </p>
                  {m.details.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[10px] font-mono text-zinc-500">
                      {m.details.slice(0, 4).map((d, i) => (
                        <li key={i} className="truncate" title={d}>
                          • {d}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        <div className="flex items-start gap-1.5 rounded-lg bg-zinc-950/70 border border-zinc-800/70 p-2 text-[10px] text-zinc-400 leading-relaxed">
          <Info className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" />
          <span>
            Toàn bộ thẻ EXIF, XMP, IPTC, C2PA và comment được xóa sạch khi xuất. (Lưu ý: SynthID nhúng ẩn trong nhiễu pixel của Google nằm ngoài metadata file.)
          </span>
        </div>
      </div>

      {/* Card 3: Export Options */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/40 p-3.5 space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
          Xuất ảnh sạch
        </h2>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">
              Định dạng
            </label>
            <select
              value={exportOptions.outputFormat}
              onChange={(e) =>
                onChangeExportOptions({
                  outputFormat: e.target.value as OutputFormatOption,
                })
              }
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            >
              <option value="original">Giữ định dạng gốc</option>
              <option value="image/png">PNG (Không nén)</option>
              <option value="image/jpeg">JPG</option>
              <option value="image/webp">WebP</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">
              Hậu tố tên file
            </label>
            <input
              type="text"
              value={exportOptions.filenameSuffix}
              onChange={(e) =>
                onChangeExportOptions({ filenameSuffix: e.target.value })
              }
              placeholder="_clean"
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-emerald-500/60"
            />
          </div>
        </div>

        {(exportOptions.outputFormat === 'image/jpeg' ||
          exportOptions.outputFormat === 'image/webp' ||
          (exportOptions.outputFormat === 'original' &&
            item.originalMime !== 'image/png')) && (
          <div>
            <div className="flex justify-between text-[11px] mb-1">
              <span className="text-zinc-400">Chất lượng nén</span>
              <span className="font-mono text-zinc-200">
                {Math.round(exportOptions.quality * 100)}%
              </span>
            </div>
            <input
              type="range"
              className="studio-slider w-full"
              min={70}
              max={100}
              step={1}
              value={Math.round(exportOptions.quality * 100)}
              onChange={(e) =>
                onChangeExportOptions({ quality: Number(e.target.value) / 100 })
              }
            />
          </div>
        )}

        <div className="space-y-2">
          {canShareFile && onShareCurrent && (
            <button
              type="button"
              onClick={onShareCurrent}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4 text-cyan-300" />
              <span>Lưu vào Ảnh / Chia sẻ</span>
            </button>
          )}

          <button
            type="button"
            onClick={onDownloadCurrent}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition-colors cursor-pointer shadow-md shadow-emerald-500/20"
          >
            <Download className="w-4 h-4" />
            <span>Tải ảnh này về máy</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
