import React, { useEffect, useState } from 'react';
import { Check, Coffee, Copy, Heart, X } from 'lucide-react';
import donateQrUrl from '../assets/donate-qr.jpg';

interface DonateModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const ACCOUNT_NUMBER = '238001862';

export const DonateModal: React.FC<DonateModalProps> = ({ isOpen, onClose }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleCopyAccount = async () => {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(ACCOUNT_NUMBER);
        ok = true;
      }
    } catch {
      ok = false;
    }

    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = ACCOUNT_NUMBER;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        ok = true;
      } catch {
        ok = false;
      }
      document.body.removeChild(ta);
    }

    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-zinc-950/80 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/95 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-800/90 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/35 flex items-center justify-center">
              <Coffee className="w-3.5 h-3.5 text-amber-400" />
            </div>
            <h2 className="text-sm font-semibold text-zinc-100">
              Mời tác giả ly cà phê
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
            title="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3.5">
          <p className="text-xs text-zinc-300 leading-relaxed">
            App làm hoàn toàn miễn phí, chạy 100% offline không quảng cáo và không giới hạn lượt dùng. Nếu công cụ giúp bạn đỡ mất công chỉnh ảnh hay cứu kịp deadline, mời mình một ly cà phê lấy sức nâng cấp thêm tính năng mới nhé — còn không cứ dùng thoải mái, vui là chính!
          </p>

          <div className="rounded-xl bg-white p-2.5 shadow-inner border border-zinc-700/60">
            <img
              src={donateQrUrl}
              alt="Mã QR VPBank NGO TUAN ANH"
              className="w-56 sm:w-60 h-auto rounded-lg block mx-auto"
            />
          </div>

          <div className="rounded-xl bg-zinc-950/90 border border-zinc-800 px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-zinc-300 truncate">
                VPBank • NGO TUAN ANH
              </p>
              <p className="text-xs font-mono font-semibold text-amber-300 tracking-wide">
                {ACCOUNT_NUMBER}
              </p>
            </div>

            <button
              type="button"
              onClick={handleCopyAccount}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer shrink-0 ${
                copied
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-200'
              }`}
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span>Đã copy!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3 text-amber-400" />
                  <span>Copy STK</span>
                </>
              )}
            </button>
          </div>

          <p className="text-[11px] text-zinc-400 flex items-center justify-center gap-1.5 pt-0.5">
            <Heart className="w-3 h-3 text-rose-400 fill-rose-400/70" />
            <span>Cảm ơn bạn đã ghé qua và ủng hộ</span>
          </p>
        </div>
      </div>
    </div>
  );
};
