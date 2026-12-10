import React from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { ImageItemState } from '../lib/imageProcessor';

interface QueueSidebarProps {
  items: ImageItemState[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
  onAddMore: () => void;
}

export const QueueSidebar: React.FC<QueueSidebarProps> = ({
  items,
  selectedId,
  onSelect,
  onRemove,
  onClearAll,
  onAddMore,
}) => {
  return (
    <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-zinc-800/80 bg-zinc-950/60 flex flex-col max-h-52 lg:max-h-none">
      <div className="px-3.5 py-2.5 border-b border-zinc-800/80 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Danh sách ({items.length})
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onAddMore}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 text-zinc-200 transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Thêm</span>
          </button>
          <button
            type="button"
            onClick={onClearAll}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-zinc-900 hover:bg-red-950/60 border border-zinc-800 hover:border-red-500/40 text-zinc-400 hover:text-red-300 transition-colors cursor-pointer"
            title="Xóa tất cả ảnh khỏi hàng đợi"
          >
            <Trash2 className="w-3 h-3" />
            <span>Xóa hết</span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-x-auto lg:overflow-y-auto lg:overflow-x-hidden p-2 flex lg:flex-col gap-1.5">
        {items.map((item) => {
          const active = item.id === selectedId;
          const isManual = item.presetId === 'manual';
          const logoDetected = item.detection.detected;
          const metaBefore = item.beforeMetadata.sensitiveCount;
          const metaAfter = item.afterMetadata?.sensitiveCount ?? 0;

          return (
            <div
              key={item.id}
              onClick={() => onSelect(item.id)}
              className={`group relative shrink-0 w-56 lg:w-full rounded-xl p-2 border transition-all cursor-pointer flex items-center gap-2.5 ${
                active
                  ? 'bg-zinc-900 border-emerald-500/50 shadow-sm shadow-emerald-500/10'
                  : 'bg-zinc-900/40 border-zinc-800/70 hover:bg-zinc-900/80 hover:border-zinc-700'
              }`}
            >
              <img
                src={item.cleanedPreviewUrl || item.originalUrl}
                alt={item.file.name}
                className="w-11 h-11 rounded-lg object-cover bg-zinc-900 border border-zinc-800 shrink-0"
              />

              <div className="min-w-0 flex-1 pr-4">
                <p className="text-xs font-medium text-zinc-100 truncate">
                  {item.file.name}
                </p>
                <p className="text-[10px] font-mono text-zinc-500 mt-0.5">
                  {item.width}×{item.height}
                </p>

                <div className="flex flex-wrap items-center gap-1 mt-1">
                  {!item.removeLogo ? (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-zinc-800 text-zinc-400">
                      Tắt xóa logo
                    </span>
                  ) : isManual ? (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                      Chỉnh tay
                    </span>
                  ) : logoDetected ? (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Đã thấy logo
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      Không thấy logo
                    </span>
                  )}

                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-medium ${
                      metaAfter === 0
                        ? 'bg-zinc-800/90 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {metaBefore > 0 ? `${metaBefore} thẻ → Sạch` : 'Meta sạch'}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(item.id);
                }}
                className="opacity-70 lg:opacity-0 group-hover:opacity-100 absolute top-1.5 right-1.5 w-5 h-5 rounded-md flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-opacity cursor-pointer"
                title="Xóa ảnh này"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
