import React from 'react';
import { AlertCircle, Folder, Loader2, LogIn, RotateCw, UploadCloud } from 'lucide-react';
import type { GoogleUserProfile, ProjectMetadata } from '../types';

export interface CanvasStateOverlaysProps {
  isLoadingProjectData: boolean;
  isLoadingProjects: boolean;
  currentProject: ProjectMetadata | null;
  projectsCount: number;
  projectDataError: string | null;
  user: GoogleUserProfile | null;
  isReconnecting: boolean;
  reconnectError: string | null;
  isDraggingFileOver: boolean;
  onReconnect: () => void;
  onRedirectReconnect: () => void;
  onOpenAuthSettings: () => void;
  onRetryLoadProject: () => void;
  onOpenProjectModal: () => void;
}

const stopOverlayPointerPropagation = {
  'data-canvas-overlay': 'true',
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onPointerUp: (e: React.PointerEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
  onContextMenu: (e: React.MouseEvent) => e.stopPropagation(),
} as const;

/**
 * Full-canvas state overlays (scoped inside the canvas stage stacking context):
 * project loading, Drive connecting, auth expired / load error, and drag-and-drop file indicator.
 */
export const CanvasStateOverlays: React.FC<CanvasStateOverlaysProps> = ({
  isLoadingProjectData,
  isLoadingProjects,
  currentProject,
  projectsCount,
  projectDataError,
  user,
  isReconnecting,
  reconnectError,
  isDraggingFileOver,
  onReconnect,
  onRedirectReconnect,
  onOpenAuthSettings,
  onRetryLoadProject,
  onOpenProjectModal,
}) => {
  const isAuthErr = Boolean(
    projectDataError &&
      (user?.isExpired ||
        /401|UNAUTHENTICATED|invalid authentication credentials|Invalid Credentials|OAuth 2|AUTH_EXPIRED/i.test(
          projectDataError
        ))
  );

  return (
    <>
      {/* Project Switching / Loading Overlay */}
      {isLoadingProjectData && currentProject && (
        <div
          {...stopOverlayPointerPropagation}
          className="absolute inset-0 z-40 bg-gray-950/75 backdrop-blur-md flex flex-col items-center justify-center p-6 animate-fadeIn select-none pointer-events-auto"
        >
          <div className="max-w-md w-full bg-gray-900/95 border border-gray-700/80 rounded-3xl p-7 shadow-2xl flex flex-col items-center text-center gap-4">
            <div className="relative">
              <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-blue-600/30 to-indigo-600/30 border border-blue-500/40 flex items-center justify-center text-blue-400 shadow-inner">
                <Folder className="w-8 h-8 text-blue-400" />
              </div>
              <div className="absolute -bottom-1 -right-1 p-1.5 bg-gray-900 rounded-full border border-gray-700 shadow-md">
                <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold text-blue-400 uppercase tracking-widest font-mono">
                切換專案畫布
              </div>
              <h3 className="text-lg font-bold text-white mt-1 truncate max-w-[320px]">
                {currentProject.name}
              </h3>
              <p className="text-xs text-gray-400 mt-2 leading-relaxed">
                正在從 Google Drive 與 Google Sheet 同步畫布節點、分頁與最新排版...
              </p>
            </div>

            <div className="w-full bg-gray-800/80 rounded-full h-1.5 overflow-hidden my-1">
              <div className="bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 h-full w-full animate-indeterminate rounded-full" />
            </div>

            <div className="flex items-center gap-2 text-xs text-gray-400">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>載入完成後即可安全編輯，請稍候</span>
            </div>
          </div>
        </div>
      )}

      {/* Initial Connecting to Google Drive Overlay */}
      {isLoadingProjects && !currentProject && (
        <div
          {...stopOverlayPointerPropagation}
          className="absolute inset-0 z-40 bg-gray-950/75 backdrop-blur-md flex flex-col items-center justify-center p-6 animate-fadeIn select-none pointer-events-auto"
        >
          <div className="max-w-md w-full bg-gray-900/95 border border-gray-700/80 rounded-3xl p-7 shadow-2xl flex flex-col items-center text-center gap-4">
            <div className="w-16 h-16 rounded-2xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400 shadow-inner">
              <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
            </div>

            <div>
              <div className="text-[11px] font-semibold text-indigo-400 uppercase tracking-widest font-mono">
                Google Drive 連線
              </div>
              <h3 className="text-lg font-bold text-white mt-1">正在讀取專案列表</h3>
              <p className="text-xs text-gray-400 mt-2 leading-relaxed">
                正在掃描 Google Drive 中的專案資料夾與 Google Sheet 試算表...
              </p>
            </div>

            <div className="w-full bg-gray-800/80 rounded-full h-1.5 overflow-hidden my-1">
              <div className="bg-gradient-to-r from-indigo-500 to-purple-500 h-full w-full animate-indeterminate rounded-full" />
            </div>

            <div className="flex items-center gap-2 text-xs text-gray-400">
              <span className="w-2 h-2 rounded-full bg-indigo-400 animate-pulse" />
              <span>初始化畫布環境中，請稍候...</span>
            </div>
          </div>
        </div>
      )}

      {/* Project Load Error / Session Expired Overlay */}
      {projectDataError && !isLoadingProjectData && (
        <div
          {...stopOverlayPointerPropagation}
          className="absolute inset-0 z-40 bg-gray-950/80 backdrop-blur-md flex flex-col items-center justify-center p-6 animate-fadeIn select-none pointer-events-auto"
        >
          <div
            className={`max-w-xs w-full bg-gray-900/95 rounded-3xl p-6 shadow-2xl flex flex-col items-center text-center gap-4 border ${
              isAuthErr ? 'border-gray-700/80' : 'border-red-500/40'
            }`}
          >
            <div
              className={`w-12 h-12 rounded-2xl flex items-center justify-center border ${
                isAuthErr
                  ? 'bg-amber-500/15 border-amber-500/30 text-amber-400'
                  : 'bg-red-500/15 border-red-500/30 text-red-400'
              }`}
            >
              {isAuthErr ? <LogIn className="w-6 h-6" /> : <AlertCircle className="w-6 h-6" />}
            </div>

            <div className="space-y-1">
              <h3 className="text-base font-bold text-white">
                {isAuthErr ? '登入已過期' : '載入畫布失敗'}
              </h3>
              <p className="text-xs text-gray-400 truncate max-w-[240px]">
                {isAuthErr ? user?.email || '請重新連線 Google 帳號' : '網路異常或無法存取專案，請重試'}
              </p>
            </div>

            <div className="flex flex-col items-center justify-center gap-2 w-full mt-1">
              {isAuthErr ? (
                <>
                  <button
                    onClick={onReconnect}
                    disabled={isReconnecting}
                    className="w-full px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold shadow-lg shadow-amber-600/25 flex items-center justify-center gap-2 transition-colors active:scale-95 cursor-pointer"
                  >
                    {isReconnecting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <LogIn className="w-4 h-4" />
                    )}
                    <span>{isReconnecting ? '連線中...' : '重新連線'}</span>
                  </button>

                  {reconnectError && (
                    <p className="text-[11px] text-amber-300/90 leading-snug">{reconnectError}</p>
                  )}

                  <div className="flex items-center justify-center gap-2 w-full">
                    <button
                      type="button"
                      onClick={onRedirectReconnect}
                      className="flex-1 px-3 py-2 rounded-xl bg-gray-800/80 hover:bg-gray-800 text-gray-300 text-xs font-medium border border-gray-700/80 transition-colors cursor-pointer"
                    >
                      跳轉登入
                    </button>
                    <button
                      type="button"
                      onClick={onOpenAuthSettings}
                      className="flex-1 px-3 py-2 rounded-xl bg-gray-800/80 hover:bg-gray-800 text-gray-300 text-xs font-medium border border-gray-700/80 transition-colors cursor-pointer"
                    >
                      帳號設定
                    </button>
                  </div>
                </>
              ) : (
                <button
                  onClick={onRetryLoadProject}
                  className="w-full px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-lg shadow-blue-600/25 flex items-center justify-center gap-2 transition-colors active:scale-95 cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                  <span>重新載入</span>
                </button>
              )}

              {projectsCount > 1 && (
                <button
                  onClick={onOpenProjectModal}
                  className="w-full px-4 py-2 rounded-xl bg-gray-800/80 hover:bg-gray-800 text-gray-300 text-xs font-medium border border-gray-700/80 transition-colors cursor-pointer"
                >
                  切換其他專案
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Drag Over Overlay Indicator */}
      {isDraggingFileOver && (
        <div className="absolute inset-4 z-40 bg-blue-600/15 backdrop-blur-[2px] border-3 border-dashed border-blue-400 rounded-3xl flex flex-col items-center justify-center gap-3 pointer-events-none animate-pulse shadow-2xl">
          <div className="p-4 bg-gray-900/90 border border-blue-500/50 text-white rounded-2xl shadow-2xl flex items-center gap-3.5">
            <div className="p-3 bg-blue-600/30 rounded-xl text-blue-400 border border-blue-500/40">
              <UploadCloud className="w-8 h-8" />
            </div>
            <div>
              <div className="font-bold text-sm text-white">放開以將圖片新增至目前畫布</div>
              <div className="text-xs text-blue-300 font-mono mt-0.5">
                支援 PNG, JPG, WEBP, GIF 等格式拖放放置
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default CanvasStateOverlays;
