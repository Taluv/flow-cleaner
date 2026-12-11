import React from 'react';
import {
  FileCheck2,
  FolderOpen,
  ImagePlus,
  Layers,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';

interface DropZoneProps {
  isDragging: boolean;
  onSelectFilesClick: () => void;
  onSelectFolderClick: () => void;
}

export const DropZone: React.FC<DropZoneProps> = ({
  isDragging,
  onSelectFilesClick,
  onSelectFolderClick,
}) => {
  return (
    <div className="flex-1 flex items-center justify-center p-4 sm:p-6">
      <div
        className={`w-full max-w-2xl rounded-2xl border-2 border-dashed p-5 sm:p-12 text-center transition-all ${
          isDragging
            ? 'border-emerald-400 bg-emerald-500/10 scale-[1.01]'
            : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700'
        }`}
      >
        <div className="mx-auto w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 border border-emerald-500/30 flex items-center justify-center mb-5">
          <ImagePlus className="w-7 h-7 text-emerald-400" />
        </div>

        <h2 className="text-xl font-semibold text-zinc-100 mb-2">
          Kéo thả ảnh từ Google Flow vào đây
        </h2>
        <p className="text-sm text-zinc-400 max-w-lg mx-auto mb-6 leading-relaxed">
          Hỗ trợ JPG, PNG, WebP • Chọn nhiều ảnh, kéo cả thư mục hoặc bấm{' '}
          <kbd className="px-1.5 py-0.5 text-xs font-mono bg-zinc-800 border border-zinc-700 rounded text-zinc-200">
            Ctrl+V
          </kbd>{' '}
          để dán trực tiếp từ clipboard.
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3 mb-8">
          <button
            type="button"
            onClick={onSelectFilesClick}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition-colors cursor-pointer shadow-lg shadow-emerald-500/20"
          >
            <ImagePlus className="w-4 h-4" />
            <span>Chọn ảnh từ máy / Thư viện</span>
          </button>

          <button
            type="button"
            onClick={onSelectFolderClick}
            className="hidden sm:inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-4 h-4 text-cyan-400" />
            <span>Chọn cả thư mục</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-left">
          <div className="rounded-xl bg-zinc-950/70 border border-zinc-800/80 p-3.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300 mb-1">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Đảo ngược Alpha</span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Tự dò logo ngôi sao 4 cánh ở góc phải và khử toán học — giữ nguyên nét tường, lá cây, chữ bên dưới.
            </p>
          </div>

          <div className="rounded-xl bg-zinc-950/70 border border-zinc-800/80 p-3.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-cyan-300 mb-1">
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Xóa sạch Metadata</span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Soi và xóa 100% EXIF, XMP (DigitalSourceType), IPTC, C2PA/JUMBF, PNG chunks &amp; ghi chú ẩn.
            </p>
          </div>

          <div className="rounded-xl bg-zinc-950/70 border border-zinc-800/80 p-3.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200 mb-1">
              <FileCheck2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>Xử lý hàng loạt</span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Chạy hoàn toàn trên trình duyệt, không tải ảnh lên server ngoài. Xuất ZIP hoặc lưu thẳng ra thư mục.
            </p>
          </div>
        </div>

        <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-zinc-500">
          <Layers className="w-3.5 h-3.5" />
          <span>Hỗ trợ mọi tỷ lệ 16:9, 9:16, 1:1 từ Google Flow &amp; Gemini</span>
        </div>
      </div>
    </div>
  );
};
