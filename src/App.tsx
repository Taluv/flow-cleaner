import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ControlPanel } from './components/ControlPanel';
import { DonateModal } from './components/DonateModal';
import { DropZone } from './components/DropZone';
import { Header } from './components/Header';
import { PreviewCanvas, type PreviewMode } from './components/PreviewCanvas';
import { QueueSidebar } from './components/QueueSidebar';
import {
  analyzeUploadedImage,
  buildCleanFilename,
  downloadAllAsZip,
  downloadBlob,
  renderCleanedImage,
  resolveOutputMime,
  saveAllToDirectory,
  shareImageBlob,
  supportsDirectoryPicker,
  supportsNativeFileShare,
  type ExportOptions,
  type ImageItemState,
} from './lib/imageProcessor';
import {
  detectFlowWatermark,
  getPresetParams,
  type WatermarkParams,
  type WatermarkPresetId,
} from './lib/watermarkEngine';

const SUPPORTED_EXT_RE = /\.(jpe?g|png|webp)$/i;

function isImageFile(file: File): boolean {
  return (
    file.type.startsWith('image/') ||
    SUPPORTED_EXT_RE.test(file.name)
  );
}

async function collectFilesFromDataTransfer(
  dataTransfer: DataTransfer,
): Promise<File[]> {
  const files: File[] = [];
  const items = dataTransfer.items;

  if (items && items.length > 0) {
    const entries: FileSystemEntry[] = [];
    for (let i = 0; i < items.length; i++) {
      const entry = items[i].webkitGetAsEntry?.();
      if (entry) {
        entries.push(entry);
      } else {
        const f = items[i].getAsFile();
        if (f && isImageFile(f)) files.push(f);
      }
    }

    const walkEntry = async (entry: FileSystemEntry): Promise<void> => {
      if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) =>
          (entry as FileSystemFileEntry).file(resolve, reject),
        );
        if (isImageFile(file)) files.push(file);
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        const readAll = async (): Promise<FileSystemEntry[]> => {
          const all: FileSystemEntry[] = [];
          while (true) {
            const batch = await new Promise<FileSystemEntry[]>((res, rej) =>
              reader.readEntries(res, rej),
            );
            if (batch.length === 0) break;
            all.push(...batch);
          }
          return all;
        };
        const children = await readAll();
        for (const child of children) {
          await walkEntry(child);
        }
      }
    };

    for (const entry of entries) {
      await walkEntry(entry);
    }
    if (files.length > 0) return files;
  }

  for (let i = 0; i < dataTransfer.files.length; i++) {
    const f = dataTransfer.files[i];
    if (isImageFile(f)) files.push(f);
  }
  return files;
}

export default function App() {
  const [items, setItems] = useState<ImageItemState[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('split');
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessingAdd, setIsProcessingAdd] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [showDonate, setShowDonate] = useState(false);

  const [exportOptions, setExportOptions] = useState<ExportOptions>({
    removeLogo: true,
    stripMetadata: true,
    outputFormat: 'original',
    quality: 0.96,
    filenameSuffix: '_clean',
  });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef<ImageItemState[]>([]);
  itemsRef.current = items;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // Cleanup URLs on unmount
  useEffect(() => {
    return () => {
      for (const it of itemsRef.current) {
        URL.revokeObjectURL(it.originalUrl);
        if (it.cleanedPreviewUrl) URL.revokeObjectURL(it.cleanedPreviewUrl);
      }
    };
  }, []);

  const ingestFiles = useCallback(
    async (rawFiles: File[]) => {
      const valid = rawFiles.filter(isImageFile);
      if (valid.length === 0) {
        showToast('Không tìm thấy ảnh JPG, PNG hoặc WebP hợp lệ.');
        return;
      }

      setIsProcessingAdd(true);
      const added: ImageItemState[] = [];

      for (const file of valid) {
        try {
          const analysis = await analyzeUploadedImage(file);
          const draft: ImageItemState = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
            file,
            originalUrl: analysis.originalUrl,
            originalMime: file.type || 'image/jpeg',
            width: analysis.width,
            height: analysis.height,
            sourceData: analysis.sourceData,
            beforeMetadata: analysis.beforeMetadata,
            detection: analysis.detection,
            presetId: 'auto',
            params: { ...analysis.detection.params },
            removeLogo: true,
            stripMetadata: true,
            cleanedData: null,
            cleanedPreviewUrl: null,
            cleanedBlob: null,
            afterMetadata: null,
            processTimeMs: 0,
          };

          const rendered = await renderCleanedImage(draft, exportOptions);
          draft.cleanedData = rendered.cleanedData;
          draft.cleanedPreviewUrl = rendered.cleanedPreviewUrl;
          draft.cleanedBlob = rendered.cleanedBlob;
          draft.afterMetadata = rendered.afterMetadata;
          draft.processTimeMs = rendered.processTimeMs;

          added.push(draft);
        } catch (err) {
          console.error('Lỗi xử lý ảnh:', file.name, err);
          showToast(`Lỗi đọc ảnh ${file.name}`);
        }
      }

      setIsProcessingAdd(false);
      if (added.length > 0) {
        setItems((prev) => [...prev, ...added]);
        setSelectedId((prev) => prev ?? added[0].id);
      }
    },
    [exportOptions, showToast],
  );

  // Clipboard paste support (Ctrl+V)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const pasted: File[] = [];
      for (let i = 0; i < dt.items.length; i++) {
        const item = dt.items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) pasted.push(f);
        }
      }
      if (pasted.length > 0) {
        e.preventDefault();
        void ingestFiles(pasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [ingestFiles]);

  const reRenderSingleItem = useCallback(
    async (
      id: string,
      updater: (cur: ImageItemState) => ImageItemState,
      customExportOpts?: ExportOptions,
    ) => {
      const target = itemsRef.current.find((x) => x.id === id);
      if (!target) return;
      const updated = updater(target);
      const rendered = await renderCleanedImage(
        updated,
        customExportOpts ?? exportOptions,
      );

      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== id) return it;
          if (it.cleanedPreviewUrl) {
            URL.revokeObjectURL(it.cleanedPreviewUrl);
          }
          return {
            ...updated,
            cleanedData: rendered.cleanedData,
            cleanedPreviewUrl: rendered.cleanedPreviewUrl,
            cleanedBlob: rendered.cleanedBlob,
            afterMetadata: rendered.afterMetadata,
            processTimeMs: rendered.processTimeMs,
          };
        }),
      );
    },
    [exportOptions],
  );

  const selectedItem =
    items.find((x) => x.id === selectedId) ?? items[0] ?? null;

  const handleRemoveItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target) {
        URL.revokeObjectURL(target.originalUrl);
        if (target.cleanedPreviewUrl) {
          URL.revokeObjectURL(target.cleanedPreviewUrl);
        }
      }
      const next = prev.filter((x) => x.id !== id);
      if (selectedId === id) {
        setSelectedId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleClearAll = () => {
    for (const it of items) {
      URL.revokeObjectURL(it.originalUrl);
      if (it.cleanedPreviewUrl) URL.revokeObjectURL(it.cleanedPreviewUrl);
    }
    setItems([]);
    setSelectedId(null);
  };

  const handleToggleRemoveLogo = (enabled: boolean) => {
    if (!selectedItem) return;
    void reRenderSingleItem(selectedItem.id, (cur) => ({
      ...cur,
      removeLogo: enabled,
    }));
  };

  const handleToggleStripMetadata = (enabled: boolean) => {
    if (!selectedItem) return;
    void reRenderSingleItem(selectedItem.id, (cur) => ({
      ...cur,
      stripMetadata: enabled,
    }));
  };

  const handleChangePreset = (presetId: WatermarkPresetId) => {
    if (!selectedItem) return;
    void reRenderSingleItem(selectedItem.id, (cur) => {
      if (presetId === 'auto') {
        const det = detectFlowWatermark(
          cur.sourceData.data,
          cur.width,
          cur.height,
        );
        return {
          ...cur,
          presetId: 'auto',
          detection: det,
          params: { ...det.params },
        };
      }
      if (presetId === 'manual') {
        return { ...cur, presetId: 'manual' };
      }
      const nextParams = getPresetParams(presetId, cur.width, cur.height);
      return {
        ...cur,
        presetId,
        params: nextParams,
      };
    });
  };

  const handleChangeParams = (patch: Partial<WatermarkParams>) => {
    if (!selectedItem) return;
    void reRenderSingleItem(selectedItem.id, (cur) => ({
      ...cur,
      presetId: 'manual',
      params: { ...cur.params, ...patch },
    }));
  };

  const handleUpdatePositionFromLoupe = (cx: number, cy: number) => {
    handleChangeParams({ cx, cy });
  };

  const handleReDetect = () => {
    if (!selectedItem) return;
    handleChangePreset('auto');
    showToast('Đã chạy lại nhận diện logo tự động.');
  };

  const handleApplyParamsToAll = async () => {
    if (!selectedItem) return;
    const refParams = selectedItem.params;
    const refWidth = selectedItem.width;
    const refHeight = selectedItem.height;
    const refOffsetRight = refWidth - refParams.cx;
    const refOffsetBottom = refHeight - refParams.cy;

    for (const it of itemsRef.current) {
      if (it.id === selectedItem.id) continue;
      // Preserve bottom-right offset proportionally or directly if same size
      const sameDim = it.width === refWidth && it.height === refHeight;
      const nextParams: WatermarkParams = sameDim
        ? { ...refParams }
        : {
            ...refParams,
            cx: Math.max(12, it.width - refOffsetRight),
            cy: Math.max(12, it.height - refOffsetBottom),
          };
      await reRenderSingleItem(it.id, (cur) => ({
        ...cur,
        presetId: selectedItem.presetId,
        removeLogo: selectedItem.removeLogo,
        stripMetadata: selectedItem.stripMetadata,
        params: nextParams,
      }));
    }
    showToast(`Đã áp dụng thông số cho toàn bộ ${items.length} ảnh.`);
  };

  const handleChangeExportOptions = async (patch: Partial<ExportOptions>) => {
    const nextOpts = { ...exportOptions, ...patch };
    setExportOptions(nextOpts);

    // Re-render current item immediately so file size & afterMetadata stay accurate
    if (selectedItem) {
      await reRenderSingleItem(selectedItem.id, (cur) => cur, nextOpts);
    }
  };

  const handleDownloadCurrent = async () => {
    if (!selectedItem) return;
    const rendered = await renderCleanedImage(selectedItem, exportOptions);
    const mime = resolveOutputMime(
      selectedItem.originalMime,
      exportOptions.outputFormat,
    );
    const name = buildCleanFilename(
      selectedItem.file.name,
      mime,
      exportOptions.filenameSuffix,
    );
    downloadBlob(rendered.cleanedBlob, name);
    showToast(`Đã tải xuống ${name}`);
  };

  const handleShareCurrent = async () => {
    if (!selectedItem) return;
    const rendered = await renderCleanedImage(selectedItem, exportOptions);
    const mime = resolveOutputMime(
      selectedItem.originalMime,
      exportOptions.outputFormat,
    );
    const name = buildCleanFilename(
      selectedItem.file.name,
      mime,
      exportOptions.filenameSuffix,
    );
    const status = await shareImageBlob(rendered.cleanedBlob, name, mime);
    if (status === 'shared') {
      showToast(`Đã mở bảng Lưu / Chia sẻ ${name}`);
    } else if (status === 'unsupported') {
      downloadBlob(rendered.cleanedBlob, name);
      showToast(`Đã tải xuống ${name}`);
    }
  };

  const handleDownloadZip = async () => {
    if (items.length === 0) return;
    setIsExporting(true);
    try {
      await downloadAllAsZip(items, exportOptions);
      showToast(`Đã xuất ${items.length} ảnh sạch thành file .ZIP`);
    } catch (err) {
      console.error(err);
      showToast('Có lỗi khi tạo file ZIP.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSaveToFolder = async () => {
    if (items.length === 0) return;
    setIsExporting(true);
    try {
      const count = await saveAllToDirectory(items, exportOptions);
      showToast(`Đã lưu ${count} ảnh sạch vào thư mục đã chọn.`);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        console.error(err);
        showToast('Không thể lưu vào thư mục.');
      }
    } finally {
      setIsExporting(false);
    }
  };

  // Drag-and-drop handlers on main container
  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const onDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsDragging(false);
    }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFiles = await collectFilesFromDataTransfer(e.dataTransfer);
    if (droppedFiles.length > 0) {
      void ingestFiles(droppedFiles);
    }
  };

  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className="min-h-dvh lg:h-screen w-full lg:overflow-hidden flex flex-col bg-zinc-950 text-zinc-100 relative"
    >
      {/* Hidden File & Folder Pickers */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void ingestFiles(Array.from(e.target.files));
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void ingestFiles(Array.from(e.target.files));
          e.target.value = '';
        }}
      />

      <Header
        imageCount={items.length}
        isExporting={isExporting}
        canSaveToFolder={supportsDirectoryPicker()}
        onAddFilesClick={() => fileInputRef.current?.click()}
        onDownloadZip={handleDownloadZip}
        onSaveToFolder={handleSaveToFolder}
        onOpenDonate={() => setShowDonate(true)}
      />

      <main className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {items.length === 0 ? (
          <DropZone
            isDragging={isDragging}
            onSelectFilesClick={() => fileInputRef.current?.click()}
            onSelectFolderClick={() => folderInputRef.current?.click()}
          />
        ) : (
          <>
            <QueueSidebar
              items={items}
              selectedId={selectedItem?.id ?? null}
              onSelect={setSelectedId}
              onRemove={handleRemoveItem}
              onClearAll={handleClearAll}
              onAddMore={() => fileInputRef.current?.click()}
            />

            {selectedItem && (
              <>
                <PreviewCanvas
                  item={selectedItem}
                  mode={previewMode}
                  onModeChange={setPreviewMode}
                  onUpdatePosition={handleUpdatePositionFromLoupe}
                />

                <ControlPanel
                  item={selectedItem}
                  exportOptions={exportOptions}
                  itemCount={items.length}
                  canShareFile={supportsNativeFileShare()}
                  onToggleRemoveLogo={handleToggleRemoveLogo}
                  onChangePreset={handleChangePreset}
                  onChangeParams={handleChangeParams}
                  onReDetect={handleReDetect}
                  onApplyParamsToAll={handleApplyParamsToAll}
                  onToggleStripMetadata={handleToggleStripMetadata}
                  onChangeExportOptions={handleChangeExportOptions}
                  onDownloadCurrent={handleDownloadCurrent}
                  onShareCurrent={handleShareCurrent}
                />
              </>
            )}
          </>
        )}
      </main>

      {/* Dragging Overlay when workspace already has images */}
      {isDragging && items.length > 0 && (
        <div className="fixed inset-0 z-50 bg-zinc-950/80 backdrop-blur-sm border-2 border-dashed border-emerald-400 m-3 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="text-center">
            <p className="text-lg font-semibold text-emerald-300">
              Thả ảnh hoặc thư mục vào đây để thêm vào hàng đợi
            </p>
            <p className="text-xs text-zinc-400 mt-1">
              Hỗ trợ JPG, PNG, WebP • Tự động nhận diện &amp; xóa sạch Metadata
            </p>
          </div>
        </div>
      )}

      {/* Loading Indicator */}
      {isProcessingAdd && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-zinc-900 border border-emerald-500/40 text-xs font-medium text-emerald-300 shadow-lg">
          Đang phân tích logo &amp; metadata...
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-4 z-50 px-4 py-2.5 rounded-xl bg-zinc-900 border border-zinc-700 text-xs font-medium text-zinc-100 shadow-xl text-center sm:text-left">
          {toast}
        </div>
      )}

      <DonateModal isOpen={showDonate} onClose={() => setShowDonate(false)} />
    </div>
  );
}
