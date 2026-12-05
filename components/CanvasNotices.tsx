import React from 'react';
import { ClipboardCheck, Loader2, RefreshCw, ShieldCheck, X } from 'lucide-react';

const TOAST_TONE_CLASSES = {
  info: 'border-blue-500/40 text-blue-200',
  success: 'border-emerald-500/40 text-emerald-200',
  warning: 'border-amber-500/40 text-amber-200',
} as const;
export type ToastTone = keyof typeof TOAST_TONE_CLASSES;

interface CanvasNoticesProps {
  isLocked?: boolean;
  deletingCount: number;
  error: string | null;
  toast: { message: string; tone: ToastTone } | null;
  rescueCount: number;
  isBoardEmpty: boolean;
  hasAppUpdate?: boolean;
  onApplyAppUpdate?: () => void;
  onDismissError: () => void;
  onRescue: () => void;
  onDismissRescue: () => void;
}

/** Render inside CanvasOverlayStack to share flow and wrapping with the model selector. */
const CanvasNotices: React.FC<CanvasNoticesProps> = ({
  isLocked = false, deletingCount, error, toast, rescueCount, isBoardEmpty,
  hasAppUpdate = false, onApplyAppUpdate,
  onDismissError, onRescue, onDismissRescue,
}) => isLocked ? null : (
  <>
    {/* Floating Deletion In-Progress Banner */}
    {deletingCount > 0 && (
      <div className="flex items-center gap-2 px-3.5 py-2 rounded-2xl max-w-full bg-gray-950/95 border border-red-500/50 text-red-300 shadow-2xl backdrop-blur-md animate-fadeIn select-none pointer-events-none">
        <Loader2 className="w-4 h-4 shrink-0 animate-spin text-red-400" />
        <span className="text-xs font-semibold leading-snug tracking-wide text-white min-w-0 [overflow-wrap:anywhere]">
          正在刪除 {deletingCount} 個節點...
        </span>
      </div>
    )}

    {/* Error Alert Banner */}
    {error && (
      <div
        role="alert"
        className="pointer-events-auto max-w-full bg-red-600/90 backdrop-blur-md text-white text-xs font-medium leading-snug px-3.5 py-2 rounded-2xl shadow-2xl border border-red-400 flex items-center gap-2 animate-fadeIn"
        onPointerDown={e => e.stopPropagation()}
      >
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</span>
        <button
          onClick={onDismissError}
          aria-label="關閉錯誤提示"
          className="shrink-0 p-0.5 text-white/80 hover:text-white cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    )}

    {/* Floating Status / Toast notification */}
    {toast && (
      <div
        role={toast.tone === 'warning' ? 'alert' : 'status'}
        className={`flex items-center gap-2 px-3.5 py-2 max-w-full bg-gray-900/90 backdrop-blur-xl border text-xs font-medium leading-snug rounded-2xl shadow-2xl animate-in fade-in slide-in-from-bottom-3 duration-200 pointer-events-none ${TOAST_TONE_CLASSES[toast.tone]}`}
      >
        <ClipboardCheck className="w-4 h-4 shrink-0" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{toast.message}</span>
      </div>
    )}

    {/* New App Version Available Pill */}
    {hasAppUpdate && onApplyAppUpdate && (
      <div
        className="pointer-events-auto flex items-center justify-between gap-2.5 px-3 sm:px-3.5 py-2 max-w-full bg-gray-900/95 backdrop-blur-xl border border-blue-500/50 text-blue-200 text-xs font-medium leading-snug rounded-2xl shadow-2xl"
        onPointerDown={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <RefreshCw className="w-3.5 h-3.5 shrink-0 text-blue-400" />
          <span className="text-white font-medium min-w-0 [overflow-wrap:anywhere]">有新版本可用</span>
        </div>
        <button
          type="button"
          onClick={onApplyAppUpdate}
          className="shrink-0 px-2.5 py-1 bg-blue-500 hover:bg-blue-400 text-white font-semibold text-xs rounded-xl transition-colors cursor-pointer whitespace-nowrap"
        >
          立即更新
        </button>
      </div>
    )}

    {/* Proactive Lost Assets Detected Pill/Banner */}
    {rescueCount > 0 && (
      <div
        className="pointer-events-auto flex items-center justify-between gap-2.5 px-3 sm:px-3.5 py-2 max-w-full bg-gray-900/95 backdrop-blur-xl border border-amber-500/50 hover:border-amber-400 text-amber-200 text-xs font-medium leading-snug rounded-2xl shadow-2xl transition-all"
        onPointerDown={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="p-1 bg-amber-500/20 text-amber-400 rounded-lg border border-amber-500/30 shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
          </div>
          <span className="font-semibold text-white min-w-0 [overflow-wrap:anywhere]">
            {isBoardEmpty
              ? `有 ${rescueCount} 張可救回圖片`
              : `發現 ${rescueCount} 張未放置圖片`}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={onRescue}
            className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-gray-950 font-bold text-xs rounded-xl shadow-md transition-all active:scale-95 cursor-pointer whitespace-nowrap"
          >
            立即救回
          </button>
          <button
            onClick={onDismissRescue}
            className="shrink-0 p-1 text-gray-400 hover:text-white rounded-lg hover:bg-gray-800 transition-colors cursor-pointer"
            title="關閉提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    )}

  </>
);

export default CanvasNotices;
