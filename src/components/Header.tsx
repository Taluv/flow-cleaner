import React from 'react';
import {
  Archive,
  Coffee,
  FolderOutput,
  Plus,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

interface HeaderProps {
  imageCount: number;
  isExporting: boolean;
  canSaveToFolder: boolean;
  onAddFilesClick: () => void;
  onDownloadZip: () => void;
  onSaveToFolder: () => void;
  onOpenDonate: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  imageCount,
  isExporting,
  canSaveToFolder,
  onAddFilesClick,
  onDownloadZip,
  onSaveToFolder,
  onOpenDonate,
}) => {
  return (
    <header className="h-14 sticky top-0 z-30 shrink-0 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
          <Sparkles className="w-4 h-4 text-emerald-400" />
        </div>
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-sm sm:text-base font-bold tracking-tight text-zinc-100 truncate">
            FlowClean
          </h1>
          <span className="hidden sm:inline-block text-xs text-zinc-400 truncate">
            Xóa Logo Flow &amp; Metadata Ảnh
          </span>
        </div>
        <div className="hidden md:flex items-center gap-1.5 ml-2 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-medium text-emerald-300">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          <span>100% Offline • Xử lý trực tiếp trên máy</span>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={onAddFilesClick}
          aria-label="Thêm ảnh"
          className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 text-zinc-200 transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Thêm ảnh</span>
        </button>

        {imageCount > 0 && (
          <>
            {canSaveToFolder && (
              <button
                type="button"
                disabled={isExporting}
                onClick={onSaveToFolder}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 border border-cyan-500/40 text-cyan-300 disabled:opacity-50 transition-colors cursor-pointer"
                title="Lưu trực tiếp tất cả ảnh sạch vào một thư mục trên máy"
              >
                <FolderOutput className="w-3.5 h-3.5" />
                <span>Lưu vào thư mục</span>
              </button>
            )}

            <button
              type="button"
              disabled={isExporting}
              onClick={onDownloadZip}
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 disabled:opacity-50 transition-colors cursor-pointer shadow-sm shadow-emerald-500/20"
            >
              <Archive className="w-3.5 h-3.5" />
              <span className="sm:hidden">
                {isExporting ? '...' : `ZIP${imageCount > 1 ? ` (${imageCount})` : ''}`}
              </span>
              <span className="hidden sm:inline">
                {isExporting
                  ? 'Đang đóng gói...'
                  : `Tải tất cả (.ZIP)${imageCount > 1 ? ` (${imageCount})` : ''}`}
              </span>
            </button>
          </>
        )}

        <button
          type="button"
          onClick={onOpenDonate}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-200 transition-colors cursor-pointer"
          title="Ủng hộ tác giả ly cà phê"
        >
          <Coffee className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden sm:inline">Mời cà phê</span>
        </button>
      </div>
    </header>
  );
};
