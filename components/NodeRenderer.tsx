import React, { useRef, useState, useEffect, Suspense } from 'react';
import { Loader2, Copy, ClipboardCopy, Trash2, ExternalLink, HardDrive, Download, Sparkles, AlertCircle, X, RotateCw, Info, Film, Pencil, Maximize2 } from 'lucide-react';
import type { CanvasNode, TextNode, ImageNode, VideoNode } from '../types';
import { getImage } from '../services/dbService';
import { getAssetBlobFromDrive } from '../services/googleDriveService';
import { getAccessToken, subscribeAuth } from '../services/googleAuthService';
import { fetchImageBlob } from '../services/atlasCloudService';
import { loadNodeImage } from '../services/imageInputService';
import { hasImageEdits, renderEditedImage } from '../utils/imageEditing';
import { CANVAS_NODE_Z } from '../utils/zIndex';

const LazyImageEditorModal = React.lazy(() =>
  import('./ImageEditorModal').then(m => ({ default: m.ImageEditorModal }))
);

interface NodeRendererProps {
  node: CanvasNode;
  zoom: number;
  isSelected: boolean;
  isCut?: boolean;
  onNodeUpdate: (id: string, updates: Partial<CanvasNode>) => void;
  onSelect: (id: string, shiftKey: boolean) => void;
  onDragStart: (e: React.PointerEvent, nodeId: string) => void;
  onDuplicateNode?: (node: CanvasNode) => void;
  onDeleteNode?: (nodeId: string) => void;
  onDownloadNode?: (node: CanvasNode) => void;
  onCopyNode?: (node: CanvasNode) => void;
  onRetryNode?: (nodeId: string) => void;
  onShowInfo?: (node: CanvasNode) => void;
  onOpenMediaViewer?: (node: CanvasNode) => void;
  isDeleting?: boolean;
  isMultiSelecting?: boolean;
  onContextMenu?: (e: React.MouseEvent, nodeId: string) => void;
  isSpacePressed?: boolean;
  isLocked?: boolean;
}

// Session-level in-memory ObjectURL cache to prevent GC thrashing and image flicker
export const nodeObjectUrlCache = new Map<string, string>();

const NodeRenderer: React.FC<NodeRendererProps> = ({
  node,
  zoom,
  isSelected,
  isCut = false,
  onNodeUpdate,
  onSelect,
  onDragStart,
  onDuplicateNode,
  onDeleteNode,
  onDownloadNode,
  onCopyNode,
  onRetryNode,
  onShowInfo,
  onOpenMediaViewer,
  isDeleting = false,
  isMultiSelecting,
  onContextMenu,
  isSpacePressed = false,
  isLocked = false,
}) => {
  const nodeRef = useRef<HTMLDivElement>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isImageEditorOpen, setIsImageEditorOpen] = useState(false);
  useEffect(() => { if (isLocked) setIsImageEditorOpen(false); }, [isLocked]);
  const [editedPreview, setEditedPreview] = useState<{ source: string; edits: ImageNode['imageEdits']; url: string } | null>(null);
  const [previewError, setPreviewError] = useState('');
  const isMedia = node.type === 'image' || node.type === 'video';
  const mediaNode = isMedia ? (node as ImageNode | VideoNode) : null;
  const targetFileId = isMedia ? (mediaNode?.driveFileId || mediaNode?.content || node.id) : null;
  const assetNodeId = node.type === 'image' ? node.activeVariantId || node.id : node.id;
  const [imageUrl, setImageUrl] = useState<string | null>(() => {
    if (!targetFileId) return null;
    return (
      nodeObjectUrlCache.get(targetFileId) ||
      (mediaNode?.content && nodeObjectUrlCache.get(mediaNode.content)) ||
      (assetNodeId && nodeObjectUrlCache.get(assetNodeId)) ||
      (targetFileId.startsWith('http://') || targetFileId.startsWith('https://') || targetFileId.startsWith('data:') ? targetFileId : null) ||
      null
    );
  });
  const [isLoadingImage, setIsLoadingImage] = useState(false);
  const [videoLoadError, setVideoLoadError] = useState(false);
  const [authTokenVersion, setAuthTokenVersion] = useState(0);

  // When user reconnects Google Auth (new valid access token), retry any media that failed to load
  useEffect(() => {
    if (!isMedia) return;
    let lastToken = getAccessToken();
    return subscribeAuth(u => {
      const nextToken = u && !u.isExpired ? u.accessToken : null;
      if (nextToken && nextToken !== lastToken) {
        lastToken = nextToken;
        setAuthTokenVersion(v => v + 1);
      }
    });
  }, [isMedia]);

  useEffect(() => {
    setVideoLoadError(false);
    if (targetFileId) {
      const cached =
        nodeObjectUrlCache.get(targetFileId) ||
        (mediaNode?.content && nodeObjectUrlCache.get(mediaNode.content)) ||
        (assetNodeId && nodeObjectUrlCache.get(assetNodeId));
      if (cached) {
        setImageUrl(cached);
        return;
      }
    }
  }, [targetFileId, assetNodeId, mediaNode?.content]);

  useEffect(() => {
    let isCancelled = false;

    if (isMedia && node.status !== 'generating' && node.status !== 'error') {
      if (!targetFileId) return;

      const cached =
        nodeObjectUrlCache.get(targetFileId) ||
        (mediaNode?.content && nodeObjectUrlCache.get(mediaNode.content)) ||
        (assetNodeId && nodeObjectUrlCache.get(assetNodeId));
      if (cached) {
        setImageUrl(cached);
        return;
      }

      // If targetFileId is already a direct URL
      if (targetFileId.startsWith('http://') || targetFileId.startsWith('https://') || targetFileId.startsWith('data:')) {
        nodeObjectUrlCache.set(targetFileId, targetFileId);
        setImageUrl(targetFileId);
        setIsLoadingImage(false);
        return;
      }

      setIsLoadingImage(true);

      const loadImage = async () => {
        try {
          // 1. Try local IndexedDB cache across all candidate keys
          let blob = await getImage(targetFileId);
          if (!blob && mediaNode?.driveFileId && mediaNode.driveFileId !== targetFileId) {
            blob = await getImage(mediaNode.driveFileId);
          }
          if (!blob && mediaNode?.content && mediaNode.content !== targetFileId) {
            blob = await getImage(mediaNode.content);
          }
          if (!blob && assetNodeId && assetNodeId !== targetFileId) {
            blob = await getImage(assetNodeId);
          }

          // 2. If not found locally, fetch from Google Drive
          if (!blob && mediaNode?.driveFileId) {
            const token = getAccessToken();
            if (token) {
              blob = await getAssetBlobFromDrive(token, mediaNode.driveFileId);
            }
          }
          if (!blob && mediaNode?.content && mediaNode.content !== mediaNode?.driveFileId) {
            const token = getAccessToken();
            if (token) {
              blob = await getAssetBlobFromDrive(token, mediaNode.content);
            }
          }

          if (isCancelled) return;

          if (blob) {
            const url = URL.createObjectURL(blob);
            nodeObjectUrlCache.set(targetFileId, url);
            if (mediaNode?.driveFileId && mediaNode.driveFileId !== targetFileId) {
              nodeObjectUrlCache.set(mediaNode.driveFileId, url);
            }
            setImageUrl(url);
          } else {
            // Never fall back to driveViewLink (it is an HTML Drive viewer page, not a valid <img> src)
            const directUrl =
              mediaNode?.content &&
              (mediaNode.content.startsWith('http://') ||
                mediaNode.content.startsWith('https://') ||
                mediaNode.content.startsWith('data:')) &&
              !mediaNode.content.includes('drive.google.com/file/')
                ? mediaNode.content
                : null;

            if (directUrl) {
              nodeObjectUrlCache.set(targetFileId, directUrl);
              setImageUrl(directUrl);
            } else {
              setImageUrl(null);
            }
          }
        } catch (err) {
          console.error('Failed to load media for node:', node.id, err);
          if (!isCancelled) setImageUrl(null);
        } finally {
          if (!isCancelled) setIsLoadingImage(false);
        }
      };

      loadImage();

      return () => {
        isCancelled = true;
      };
    }
  }, [node.id, assetNodeId, mediaNode?.driveFileId, mediaNode?.content, node.type, node.status, targetFileId, isMedia, authTokenVersion]);

  const imageEdits = node.type === 'image' ? node.imageEdits : undefined;
  useEffect(() => {
    let cancelled = false;
    let previewUrl: string | undefined;
    let releaseSource: (() => void) | undefined;
    setPreviewError('');
    if (!imageUrl || !hasImageEdits(imageEdits)) { setEditedPreview(null); return; }
    loadNodeImage(node as ImageNode, imageUrl, fetchImageBlob).then(loaded => {
      if (cancelled) { loaded.release(); return; }
      releaseSource = loaded.release;
      const rendered = renderEditedImage(loaded.image, imageEdits);
      rendered.toBlob(blob => {
        if (cancelled) return;
        if (!blob) { setPreviewError('無法預覽修改後的圖片'); return; }
        previewUrl = URL.createObjectURL(blob);
        setEditedPreview({ source: imageUrl, edits: imageEdits, url: previewUrl });
      }, 'image/png');
    }).catch(error => { if (!cancelled) setPreviewError(error.message); });
    return () => { cancelled = true; releaseSource?.(); if (previewUrl) URL.revokeObjectURL(previewUrl); };
  }, [imageUrl, imageEdits]);
  const displayImageUrl = hasImageEdits(imageEdits)
    ? (editedPreview?.source === imageUrl && editedPreview.edits === imageEdits ? editedPreview.url : null)
    : imageUrl;

  const pointerDownPosRef = useRef<{ x: number; y: number; wasSelected: boolean } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => () => clearLongPressTimer(), []);

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [isEditing]);

  useEffect(() => {
    const cancelTouchInteractions = () => {
      clearLongPressTimer();
      pointerDownPosRef.current = null;
    };
    window.addEventListener('aimixboard:multitouch-start', cancelTouchInteractions);
    return () => window.removeEventListener('aimixboard:multitouch-start', cancelTouchInteractions);
  }, []);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (isSpacePressed || isEditing) return;
    if (e.button !== 0) return; // Ignore right click or middle click
    // Never hijack pointerdown/drag when interacting with controls inside a node
    if ((e.target as HTMLElement)?.closest?.('button, a, input, textarea, select')) {
      e.stopPropagation();
      return;
    }
    e.stopPropagation();

    pointerDownPosRef.current = { x: e.clientX, y: e.clientY, wasSelected: isSelected };

    // On touch devices, a 450ms press without moving opens the node context menu
    clearLongPressTimer();
    if (e.pointerType === 'touch' && onContextMenu && !isLocked) {
      const startX = e.clientX;
      const startY = e.clientY;
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        onContextMenu(
          {
            clientX: startX,
            clientY: startY,
            preventDefault: () => {},
            stopPropagation: () => {},
          } as unknown as React.MouseEvent,
          node.id
        );
      }, 450);
    }

    // If node is already selected and shift is not pressed, defer single-selection collapse
    // to pointer up if no dragging occurred. This preserves multi-selection when dragging multiple nodes!
    if (!isSelected || e.shiftKey) {
      onSelect(node.id, e.shiftKey);
    }
    onDragStart(e, node.id);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (longPressTimerRef.current && pointerDownPosRef.current) {
      const dx = e.clientX - pointerDownPosRef.current.x;
      const dy = e.clientY - pointerDownPosRef.current.y;
      if (Math.hypot(dx, dy) > 8) {
        clearLongPressTimer();
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    clearLongPressTimer();
    if (isSpacePressed || isEditing) return;
    if (e.button !== 0) return;

    if (pointerDownPosRef.current) {
      const dx = Math.abs(e.clientX - pointerDownPosRef.current.x);
      const dy = Math.abs(e.clientY - pointerDownPosRef.current.y);
      const wasSelected = pointerDownPosRef.current.wasSelected;
      pointerDownPosRef.current = null;

      // If this was a click without drag movement on an already selected node in a multi-selection
      if (dx < 6 && dy < 6 && isSelected && !e.shiftKey && isMultiSelecting) {
        onSelect(node.id, false);
      } else if (
        dx < 6 &&
        dy < 6 &&
        e.pointerType === 'touch' &&
        wasSelected &&
        !isMultiSelecting &&
        !isLocked &&
        node.type === 'text' &&
        (!node.status || node.status === 'idle')
      ) {
        // On touch devices, tapping an already-selected text node enters edit mode reliably
        setIsEditing(true);
      }
    }
  };

  const handleDoubleClick = () => {
    if (isSpacePressed || isLocked) return;
    if (node.type === 'text') {
      setIsEditing(true);
    } else if (node.type === 'image' && imageUrl && (!node.status || node.status === 'idle')) {
      setIsImageEditorOpen(true);
    }
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onNodeUpdate(node.id, { content: e.target.value });
  };

  const handleTextBlur = () => {
    setIsEditing(false);
  };

  type ResizeDirection = 'se' | 's' | 'e' | 'sw' | 'w' | 'ne' | 'n' | 'nw';

  const startResize = (e: React.PointerEvent, dir: ResizeDirection) => {
    if (isSpacePressed) return;
    e.stopPropagation();
    onSelect(node.id, e.shiftKey);

    const activePointerId = e.pointerId;
    const isTouchResize = e.pointerType === 'touch';
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startWidth = node.width;
    const startHeight = node.height;
    const startNodeX = node.x;
    const startNodeY = node.y;
    let didResize = false;

    const doResize = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== activePointerId) return;
      if (isTouchResize && !didResize && Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY) < 8) {
        return;
      }
      didResize = true;
      const dx = (moveEvent.clientX - startClientX) / zoom;
      const dy = (moveEvent.clientY - startClientY) / zoom;

      let newWidth = startWidth;
      let newHeight = startHeight;
      let newX = startNodeX;
      let newY = startNodeY;

      // Horizontal resize
      if (dir === 'se' || dir === 'e' || dir === 'ne') {
        newWidth = Math.max(60, startWidth + dx);
      } else if (dir === 'sw' || dir === 'w' || dir === 'nw') {
        newWidth = Math.max(60, startWidth - dx);
        newX = startNodeX + (startWidth - newWidth);
      }

      // Vertical resize
      if (dir === 'se' || dir === 's' || dir === 'sw') {
        newHeight = Math.max(40, startHeight + dy);
      } else if (dir === 'ne' || dir === 'n' || dir === 'nw') {
        newHeight = Math.max(40, startHeight - dy);
        newY = startNodeY + (startHeight - newHeight);
      }

      onNodeUpdate(node.id, {
        x: newX,
        y: newY,
        width: newWidth,
        height: newHeight,
      });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', doResize);
      window.removeEventListener('pointerup', stopResize);
      window.removeEventListener('pointercancel', stopResize);
      window.removeEventListener('aimixboard:multitouch-start', abortResize);
    };

    const abortResize = () => {
      cleanup();
      if (didResize) {
        onNodeUpdate(node.id, {
          x: startNodeX,
          y: startNodeY,
          width: startWidth,
          height: startHeight,
        });
      }
    };

    const stopResize = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== activePointerId) return;
      cleanup();
    };

    window.addEventListener('pointermove', doResize);
    window.addEventListener('pointerup', stopResize);
    window.addEventListener('pointercancel', stopResize);
    window.addEventListener('aimixboard:multitouch-start', abortResize);
  };

  const outlineWidth = Math.max(1.5, Math.min(5, 2 / zoom));
  const outlineOffset = Math.max(1, Math.min(4, 2 / zoom));

  const commonStyle: React.CSSProperties = {
    width: `${node.width}px`,
    height: `${node.height}px`,
    transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
    zIndex: isSelected ? (isMultiSelecting ? CANVAS_NODE_Z.multiSelected : CANVAS_NODE_Z.activeSelected) : undefined,
    willChange: isSelected ? 'transform' : 'auto',
    contain: 'layout style',
    outline: isCut
      ? `${outlineWidth}px dashed #60a5fa`
      : isSelected
      ? `${outlineWidth}px solid #3b82f6`
      : node.status === 'generating' || node.status === 'error'
      ? 'none'
      : '1px solid rgba(75, 85, 99, 0.4)',
    outlineOffset: `${outlineOffset}px`,
    transition: 'box-shadow 0.15s ease',
  };

  const imageNode = node.type === 'image' ? (node as ImageNode) : null;

  return (
    <div
      ref={nodeRef}
      className={`node-renderer absolute z-[1] hover:z-[20] rounded-xl shadow-xl group select-none transition-shadow hover:shadow-2xl ${
        isCut
          ? 'opacity-40 border-2 border-dashed border-blue-400'
          : node.status === 'generating'
          ? 'bg-gray-900/95 border-2 border-blue-500/50 border-dashed overflow-hidden'
          : node.status === 'error'
          ? 'bg-gray-900/95 border-2 border-red-500/50 border-dashed overflow-hidden'
          : 'bg-gray-800/95 border border-gray-700/80'
      } ${
        isDeleting ? 'opacity-70 pointer-events-none scale-[0.98]' : isSpacePressed ? 'pointer-events-none' : 'cursor-grab active:cursor-grabbing'
      }`}
      style={commonStyle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={clearLongPressTimer}
      onDoubleClick={handleDoubleClick}
      onContextMenu={e => {
        if (isSpacePressed) return;
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e, node.id);
      }}
      data-node-id={node.id}
    >
      {/* Deleting In-Progress Overlay */}
      {isDeleting && (
        <div className="absolute inset-0 z-50 bg-gray-950/85 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 rounded-xl text-red-400 select-none pointer-events-auto animate-fadeIn">
          <div className="p-2 rounded-xl bg-red-500/15 border border-red-500/30 shadow-inner">
            <Loader2 className="w-5 h-5 animate-spin text-red-400" />
          </div>
          <span className="text-xs font-semibold text-white tracking-wide">正在刪除...</span>
        </div>
      )}

      {/* 1. Generating Placeholder State */}
      {node.status === 'generating' && (
        <div className="w-full h-full relative flex flex-col justify-between gap-2 p-3 overflow-hidden select-none">
          {/* Shimmer gradient overlay */}
          <div className="absolute inset-0 bg-gradient-to-r from-transparent via-blue-500/10 to-transparent -translate-x-full animate-shimmer pointer-events-none" />

          {/* Top Bar: Model Badge & Cancel Button */}
          <div className="flex items-center justify-between gap-1.5 z-10 min-w-0 shrink-0">
            <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/30 text-blue-300 text-[10px] font-medium backdrop-blur-sm shadow-sm min-w-0">
              <Sparkles className="w-3 h-3 text-amber-300 animate-pulse shrink-0" />
              <span className="truncate">{node.generationModel || 'Gemini'}</span>
            </div>

            {onDeleteNode && (
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation();
                  onDeleteNode(node.id);
                }}
                className="p-1 rounded-lg text-gray-400 hover:text-red-400 hover:bg-gray-800/80 transition-colors pointer-events-auto shrink-0 cursor-pointer"
                title="取消此生成任務"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Center: Spinner and Status Text */}
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 text-center px-1 z-10 overflow-hidden">
            <div className="relative flex items-center justify-center shrink-0">
              <div className="w-9 h-9 rounded-full border-2 border-blue-500/20 border-t-blue-400 animate-spin" />
              <Sparkles className="w-3.5 h-3.5 text-blue-400 absolute animate-pulse" />
            </div>

            <div className="space-y-0.5 min-w-0 max-w-full">
              <div className="text-xs font-semibold text-white flex items-center justify-center gap-1 truncate">
                <span>AI 生成處理中</span>
                <span className="flex gap-0.5 ml-0.5 shrink-0">
                  <span className="w-1 h-1 rounded-full bg-blue-400 animate-bounce [animation-delay:-0.3s]" />
                  <span className="w-1 h-1 rounded-full bg-blue-400 animate-bounce [animation-delay:-0.15s]" />
                  <span className="w-1 h-1 rounded-full bg-blue-400 animate-bounce" />
                </span>
              </div>
              <p className="text-[10px] text-blue-300/70 font-medium truncate">
                可繼續在畫布上進行操作
              </p>
            </div>
          </div>

          {/* Bottom Bar: Prompt Snippet */}
          {node.generationPrompt ? (
            <div className="w-full pt-1.5 border-t border-gray-800/80 z-10 shrink-0 min-w-0">
              <p
                className="text-[10px] text-gray-400 truncate text-center font-sans px-1"
                title={node.generationPrompt}
              >
                "{node.generationPrompt}"
              </p>
            </div>
          ) : (
            <div className="h-1 shrink-0" />
          )}
        </div>
      )}

      {/* 2. Error State */}
      {node.status === 'error' && (
        <div className="w-full h-full relative flex flex-col justify-between gap-2 p-3 overflow-hidden select-none bg-red-950/20 border-2 border-red-500/40 rounded-xl">
          <div className="w-full flex items-center justify-between gap-1.5 z-10 shrink-0 min-w-0">
            <span className="text-[10px] font-mono text-red-400 font-semibold uppercase tracking-wider flex items-center gap-1 truncate">
              <AlertCircle className="w-3 h-3 text-red-400 shrink-0" />
              <span className="truncate">生成失敗</span>
            </span>
            {onDeleteNode && (
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation();
                  onDeleteNode(node.id);
                }}
                className="p-1 rounded-lg text-gray-400 hover:text-red-400 hover:bg-gray-800/80 transition-colors pointer-events-auto cursor-pointer shrink-0"
                title="清除此錯誤節點"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col items-center justify-center gap-1.5 text-center px-1 z-10 w-full"
            onWheel={e => {
              if (e.currentTarget.scrollHeight > e.currentTarget.clientHeight) {
                e.stopPropagation();
              }
            }}
          >
            {node.generationPrompt && (
              <div
                className="text-[11px] text-gray-300 line-clamp-2 max-w-full bg-gray-900/80 px-2 py-1 rounded-lg border border-gray-700/60 font-sans [overflow-wrap:anywhere]"
                title={node.generationPrompt}
              >
                "{node.generationPrompt}"
              </div>
            )}
            <p
              className="text-[10px] text-red-300/90 line-clamp-3 max-w-full leading-relaxed [overflow-wrap:anywhere] font-mono"
              title={node.errorMessage}
            >
              {node.errorMessage || '請檢查網路連線或 API Key 設定。'}
            </p>
          </div>

          <div className="w-full flex flex-wrap items-center justify-center gap-1.5 z-10 shrink-0">
            {onRetryNode && (
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation();
                  onRetryNode(node.id);
                }}
                className="px-3 py-1.5 text-xs font-semibold bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white rounded-xl shadow-md transition-all active:scale-95 flex items-center gap-1.5 cursor-pointer pointer-events-auto whitespace-nowrap"
                title="重新發送此節點的生成任務"
              >
                <RotateCw className="w-3.5 h-3.5 shrink-0" />
                <span>重試生成</span>
              </button>
            )}
            {onDeleteNode && (
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation();
                  onDeleteNode(node.id);
                }}
                className="px-2.5 py-1.5 text-xs text-gray-400 hover:text-gray-200 bg-gray-800/90 hover:bg-gray-700/90 rounded-xl border border-gray-700/80 transition-colors pointer-events-auto cursor-pointer whitespace-nowrap"
              >
                移除
              </button>
            )}
          </div>
        </div>
      )}

      {/* 3. Normal Text Node Content */}
      {(!node.status || node.status === 'idle') && node.type === 'text' &&
        (isEditing ? (
          <textarea
            ref={textareaRef}
            value={(node as TextNode).content}
            onChange={handleTextChange}
            onBlur={handleTextBlur}
            onPointerDown={e => e.stopPropagation()}
            onPointerUp={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
            onWheel={e => e.stopPropagation()}
            onKeyDown={e => {
              // Prevent spacebar or backspace from bubbling to canvas shortcuts while typing
              e.stopPropagation();
            }}
            autoFocus
            onFocus={e => {
              const val = e.target.value;
              if (val === '輸入文字提示詞...' || val === '點此輸入提示詞或文字...') {
                e.target.select();
              }
            }}
            className="w-full h-full p-3 text-white bg-gray-900/60 border-0 rounded-xl resize-none focus:ring-0 focus:outline-none font-sans text-base sm:text-sm leading-relaxed select-text touch-auto"
          />
        ) : (
          <div
            className="w-full h-full p-3 overflow-y-auto overflow-x-hidden overscroll-contain whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-gray-100 text-sm leading-relaxed font-sans rounded-xl"
            onWheel={e => {
              if (e.currentTarget.scrollHeight > e.currentTarget.clientHeight) {
                e.stopPropagation();
              }
            }}
          >
            {(node as TextNode).content}
          </div>
        ))}

      {/* 4. Normal Image Node Content */}
      {(!node.status || node.status === 'idle') && node.type === 'image' && (
        <div className="w-full h-full relative flex items-center justify-center overflow-hidden rounded-xl bg-gray-950/60">
          {isLoadingImage ? (
            <div className="flex flex-col items-center gap-2 text-gray-400">
              <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
              <span className="text-[11px]">載入 Drive 資源...</span>
            </div>
          ) : imageUrl ? (
            displayImageUrl ? <img
              src={displayImageUrl}
              alt={mediaNode?.originalFileName || 'Asset'}
              className={`w-full h-full object-contain rounded-xl ${hasImageEdits(imageEdits) ? 'image-transparency-grid' : ''}`}
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => {
                if (targetFileId) nodeObjectUrlCache.delete(targetFileId);
                if (mediaNode?.content) nodeObjectUrlCache.delete(mediaNode.content);
                if (mediaNode?.driveFileId) nodeObjectUrlCache.delete(mediaNode.driveFileId);
                setImageUrl(null);
              }}
            /> : <span className="text-xs text-gray-400">{previewError || '正在套用圖片修改...'}</span>
          ) : (
            <div className="w-full h-full min-h-0 overflow-hidden text-gray-500 text-xs text-center p-2.5 flex flex-col items-center justify-center gap-1.5">
              <span className="font-medium text-gray-400 truncate max-w-full">無法載入圖像資源</span>
              {mediaNode?.originalFileName && (
                <span className="text-[10px] text-gray-500 font-mono truncate max-w-full px-1" title={mediaNode.originalFileName}>
                  {mediaNode.originalFileName}
                </span>
              )}
              <button
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (targetFileId) nodeObjectUrlCache.delete(targetFileId);
                  setIsLoadingImage(true);
                  const token = getAccessToken();
                  if (token && mediaNode?.driveFileId) {
                    getAssetBlobFromDrive(token, mediaNode.driveFileId)
                      .then((b) => {
                        if (b) {
                          const url = URL.createObjectURL(b);
                          nodeObjectUrlCache.set(targetFileId, url);
                          setImageUrl(url);
                        }
                      })
                      .finally(() => setIsLoadingImage(false));
                  } else {
                    setIsLoadingImage(false);
                  }
                }}
                className="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 text-[11px] text-gray-300 transition-colors border border-gray-700 shrink-0 cursor-pointer"
              >
                重試載入
              </button>
            </div>
          )}

          {imageUrl && <button type="button" disabled={isLocked} aria-label="編輯圖片" title="標注、擦除與裁切圖片"
            onPointerDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); setIsImageEditorOpen(true); }}
            className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-lg border border-gray-600 bg-gray-900/90 px-2 py-1 text-[11px] text-gray-100 hover:bg-blue-700 shadow-md max-w-[calc(100%-0.75rem)]">
            <Pencil className="w-3 h-3 shrink-0" /><span className="truncate">編輯</span>
          </button>}
          {hasImageEdits(imageEdits) && <span className="absolute top-1.5 left-1.5 rounded bg-blue-950/90 px-1.5 py-0.5 text-[10px] text-blue-200 pointer-events-none">已修改</span>}
          {isImageEditorOpen && !isLocked && imageUrl && <div onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}
            onDoubleClick={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}>
            <Suspense fallback={null}>
              <LazyImageEditorModal sourceUrl={imageUrl} sourceNode={node} initialEdits={imageEdits} onClose={() => setIsImageEditorOpen(false)}
                onSave={edits => { onNodeUpdate(node.id, { imageEdits: edits }); setIsImageEditorOpen(false); }} />
            </Suspense>
          </div>}

          {/* Quick Download Hover Button for Images */}
          {onDownloadNode && (
            <button
              type="button"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onDownloadNode(node);
              }}
              className="absolute bottom-1.5 right-1.5 p-1 rounded bg-gray-900/85 hover:bg-gray-800 backdrop-blur-sm border border-gray-700 text-emerald-400 hover:text-emerald-300 transition-all opacity-0 group-hover:opacity-100 shadow-md cursor-pointer"
              title="快速下載此圖片檔案"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* 5. Normal Video Node Content */}
      {(!node.status || node.status === 'idle') && node.type === 'video' && (
        <div className="w-full h-full relative flex items-center justify-center overflow-hidden rounded-xl bg-black">
          {isLoadingImage ? (
            <div className="flex flex-col items-center gap-2 text-gray-400">
              <Loader2 className="w-6 h-6 animate-spin text-rose-400" />
              <span className="text-[11px]">載入影片資源...</span>
            </div>
          ) : imageUrl && !videoLoadError ? (
            <video
              src={imageUrl}
              controls
              preload="metadata"
              loop
              muted
              playsInline
              className="w-full h-full object-contain rounded-xl"
              onError={async () => {
                console.warn('Video failed to play with URL:', imageUrl);
                // If it was a direct external URL, attempt to proxy/fetch blob once
                const directUrl =
                  (mediaNode?.content && mediaNode.content.startsWith('http') ? mediaNode.content : null) ||
                  (mediaNode?.driveViewLink && mediaNode.driveViewLink.startsWith('http') ? mediaNode.driveViewLink : null);
                if (directUrl && !imageUrl.startsWith('blob:')) {
                  try {
                    const b = await fetchImageBlob(directUrl);
                    if (b) {
                      const vBlob = b.type?.includes('video') ? b : new Blob([b], { type: 'video/mp4' });
                      const objUrl = URL.createObjectURL(vBlob);
                      if (targetFileId) nodeObjectUrlCache.set(targetFileId, objUrl);
                      setImageUrl(objUrl);
                      setVideoLoadError(false);
                      return;
                    }
                  } catch {
                    // Fall through to error UI
                  }
                }
                setVideoLoadError(true);
              }}
              onPointerDown={e => {
                // Only stop propagation if clicking in the native bottom control bar area (~44px from bottom)
                // This preserves playback scrubbing/volume while allowing the entire upper video body to drag/select the node!
                const rect = e.currentTarget.getBoundingClientRect();
                if (e.clientY >= rect.bottom - 44) {
                  e.stopPropagation();
                }
              }}
            />
          ) : (
            <div className="w-full h-full min-h-0 overflow-hidden text-gray-500 text-xs text-center p-2.5 flex flex-col items-center justify-center gap-1.5">
              <Film className="w-6 h-6 text-gray-500 shrink-0" />
              <span className="font-medium text-gray-400 truncate max-w-full">無法預覽影片</span>
              {mediaNode?.originalFileName && (
                <span className="text-[10px] text-gray-500 font-mono truncate max-w-full px-1" title={mediaNode.originalFileName}>
                  {mediaNode.originalFileName}
                </span>
              )}
              <div className="flex flex-wrap items-center justify-center gap-1.5 mt-0.5">
                {(mediaNode?.driveViewLink || (mediaNode?.content && mediaNode.content.startsWith('http'))) && (
                  <a
                    href={mediaNode.driveViewLink || mediaNode.content}
                    target="_blank"
                    rel="noreferrer noopener"
                    onPointerDown={e => e.stopPropagation()}
                    className="flex items-center gap-1 px-2 py-1 rounded bg-rose-950/60 hover:bg-rose-900/80 text-[11px] text-rose-300 border border-rose-800/60 transition-colors whitespace-nowrap"
                  >
                    <ExternalLink className="w-3 h-3 shrink-0" />
                    開啟原始影片
                  </a>
                )}
                <button
                  type="button"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (targetFileId) nodeObjectUrlCache.delete(targetFileId);
                    setVideoLoadError(false);
                    setIsLoadingImage(true);
                    try {
                      // 1. Try Drive blob
                      const token = getAccessToken();
                      if (token && mediaNode?.driveFileId) {
                        const b = await getAssetBlobFromDrive(token, mediaNode.driveFileId);
                        if (b) {
                          const url = URL.createObjectURL(b);
                          if (targetFileId) nodeObjectUrlCache.set(targetFileId, url);
                          setImageUrl(url);
                          return;
                        }
                      }
                      // 2. Try fetching direct URL via CORS proxy
                      const direct =
                        (mediaNode?.content && mediaNode.content.startsWith('http') ? mediaNode.content : null) ||
                        (mediaNode?.driveViewLink && mediaNode.driveViewLink.startsWith('http') ? mediaNode.driveViewLink : null);
                      if (direct) {
                        const b = await fetchImageBlob(direct);
                        if (b) {
                          const vBlob = b.type?.includes('video') ? b : new Blob([b], { type: 'video/mp4' });
                          const url = URL.createObjectURL(vBlob);
                          if (targetFileId) nodeObjectUrlCache.set(targetFileId, url);
                          setImageUrl(url);
                          return;
                        }
                      }
                    } catch (err) {
                      console.warn('Retry video loading failed:', err);
                    } finally {
                      setIsLoadingImage(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 text-[11px] text-gray-300 transition-colors border border-gray-700"
                >
                  重試載入
                </button>
              </div>
            </div>
          )}

          {/* Top Video Header & Drag Handle (Allows easy dragging without interfering with video controls) */}
          <div
            className="absolute top-0 left-0 right-0 h-9 bg-gradient-to-b from-black/80 via-black/40 to-transparent flex items-center justify-between px-2.5 z-20 cursor-grab active:cursor-grabbing pointer-events-auto"
            title="按住此處可拖曳影片節點"
          >
            <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-sm border border-rose-500/30 text-[10px] text-rose-300 font-medium select-none shadow-sm pointer-events-none">
              <Film className="w-3 h-3 text-rose-400" />
              <span>MP4 影片</span>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[9px] text-gray-300/80 bg-black/50 px-1.5 py-0.5 rounded border border-white/10 opacity-0 group-hover:opacity-100 transition-opacity select-none pointer-events-none">
                按住此處可拖曳
              </span>
              {(mediaNode?.driveViewLink || (mediaNode?.content && mediaNode.content.startsWith('http'))) && (
                <a
                  href={mediaNode.driveViewLink || mediaNode.content}
                  target="_blank"
                  rel="noreferrer noopener"
                  onClick={e => e.stopPropagation()}
                  className="p-1 rounded bg-black/60 hover:bg-black/90 backdrop-blur-sm border border-gray-700 text-gray-300 hover:text-white transition-all opacity-0 group-hover:opacity-100 shadow-md"
                  title="在新分頁開啟原始影片"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {onDownloadNode && (
                <button
                  onClick={e => {
                    e.stopPropagation();
                    onDownloadNode(node);
                  }}
                  className="p-1 rounded bg-black/60 hover:bg-black/90 backdrop-blur-sm border border-gray-700 text-rose-400 hover:text-rose-300 transition-all opacity-0 group-hover:opacity-100 shadow-md"
                  title="快速下載此影片檔案 (.mp4)"
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating Action Menu when Single Node Selected - Inverse scaled so it stays 100% constant size */}
      {isSelected && !isMultiSelecting && node.status !== 'generating' && node.status !== 'error' && (
        <div
          className="absolute -top-3 left-0 flex items-center gap-0.5 bg-gray-900/95 backdrop-blur-md border border-gray-700/80 p-1 rounded-xl shadow-2xl z-30 pointer-events-auto"
          style={{
            transform: `translateY(-100%) scale(${1 / zoom})`,
            transformOrigin: 'bottom left',
          }}
          onPointerDown={e => e.stopPropagation()}
        >
          {isMedia && onOpenMediaViewer && !isLocked && (
            <button
              type="button"
              onClick={() => onOpenMediaViewer(node)}
              className="p-2 sm:p-1.5 text-gray-300 hover:text-indigo-300 hover:bg-gray-800 rounded-lg transition-colors cursor-pointer"
              title="全螢幕純看圖"
              aria-label="全螢幕純看圖"
            >
              <Maximize2 className="w-3.5 h-3.5 text-indigo-400" />
            </button>
          )}

          {node.type === 'text' && !isLocked && (
            <button
              onMouseDown={e => e.preventDefault()}
              onClick={() => setIsEditing(prev => !prev)}
              className={`p-2 sm:p-1.5 rounded-lg transition-colors ${
                isEditing
                  ? 'bg-blue-600 text-white'
                  : 'text-gray-300 hover:text-amber-300 hover:bg-gray-800'
              }`}
              title={isEditing ? '完成文字編輯' : '編輯文字提示詞'}
              aria-label={isEditing ? '完成文字編輯' : '編輯文字提示詞'}
            >
              <Pencil className="w-3.5 h-3.5 text-amber-400" />
            </button>
          )}

          {node.type === 'image' && imageUrl && !isLocked && (
            <button
              onClick={() => setIsImageEditorOpen(true)}
              className="p-2 sm:p-1.5 text-gray-300 hover:text-amber-300 hover:bg-gray-800 rounded-lg transition-colors"
              title="編輯圖片（標記／裁切／去背）"
              aria-label="編輯圖片"
            >
              <Pencil className="w-3.5 h-3.5 text-amber-400" />
            </button>
          )}

          {onShowInfo && (
            <button
              onClick={() => onShowInfo(node)}
              className="p-2 sm:p-1.5 text-gray-300 hover:text-blue-300 hover:bg-gray-800 rounded-lg transition-colors"
              title="檢視節點詳細資訊 (Info)"
            >
              <Info className="w-3.5 h-3.5 text-blue-400" />
            </button>
          )}

          {onDownloadNode && (
            <button
              onClick={() => onDownloadNode(node)}
              className="p-2 sm:p-1.5 text-gray-300 hover:text-emerald-300 hover:bg-gray-800 rounded-lg transition-colors"
              title={node.type === 'video' ? '下載影片檔案 (.mp4)' : node.type === 'image' ? '下載原始圖片' : '下載文字內容 (.txt)'}
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
            </button>
          )}

          {node.type === 'image' && onCopyNode && (
            <button
              onClick={() => onCopyNode(node)}
              className="p-2 sm:p-1.5 text-gray-300 hover:text-blue-300 hover:bg-gray-800 rounded-lg transition-colors"
              title="複製圖片到剪貼簿"
              aria-label="複製圖片到剪貼簿"
            >
              <ClipboardCopy className="w-3.5 h-3.5 text-blue-400" />
            </button>
          )}

          {onDuplicateNode && (
            <button
              onClick={() => onDuplicateNode(node)}
              className="p-2 sm:p-1.5 text-gray-300 hover:text-blue-300 hover:bg-gray-800 rounded-lg transition-colors"
              title="在畫布上製作複本"
            >
              <Copy className="w-3.5 h-3.5 text-blue-400" />
            </button>
          )}

          {mediaNode?.driveViewLink && (
            <a
              href={mediaNode.driveViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className="p-2 sm:p-1.5 text-gray-300 hover:text-emerald-400 hover:bg-gray-800 rounded-lg transition-colors"
              title="在 Google Drive 開啟此檔案"
            >
              <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
            </a>
          )}

          {onDeleteNode && (
            <button
              onClick={() => onDeleteNode(node.id)}
              className="p-2 sm:p-1.5 text-gray-400 hover:text-red-400 hover:bg-gray-800 rounded-lg transition-colors"
              title="刪除節點 (Delete)"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Seamless Frame Resize Zones (Larger corner hit targets for touch) */}
      {node.status !== 'generating' && !isEditing && (
        <>
          {/* 4 Corners */}
          <div
            className="absolute -bottom-2.5 -right-2.5 w-6 h-6 sm:-bottom-1.5 sm:-right-1.5 sm:w-4 sm:h-4 cursor-nwse-resize z-20 flex items-center justify-center"
            onPointerDown={e => startResize(e, 'se')}
          >
            {isSelected && <span className="w-2.5 h-2.5 sm:hidden rounded-full bg-blue-500 ring-2 ring-gray-950 shadow" />}
          </div>
          <div
            className="absolute -bottom-2.5 -left-2.5 w-6 h-6 sm:-bottom-1.5 sm:-left-1.5 sm:w-4 sm:h-4 cursor-nesw-resize z-20 flex items-center justify-center"
            onPointerDown={e => startResize(e, 'sw')}
          >
            {isSelected && <span className="w-2.5 h-2.5 sm:hidden rounded-full bg-blue-500 ring-2 ring-gray-950 shadow" />}
          </div>
          <div
            className="absolute -top-2.5 -right-2.5 w-6 h-6 sm:-top-1.5 sm:-right-1.5 sm:w-4 sm:h-4 cursor-nesw-resize z-20 flex items-center justify-center"
            onPointerDown={e => startResize(e, 'ne')}
          >
            {isSelected && <span className="w-2.5 h-2.5 sm:hidden rounded-full bg-blue-500 ring-2 ring-gray-950 shadow" />}
          </div>
          <div
            className="absolute -top-2.5 -left-2.5 w-6 h-6 sm:-top-1.5 sm:-left-1.5 sm:w-4 sm:h-4 cursor-nwse-resize z-20 flex items-center justify-center"
            onPointerDown={e => startResize(e, 'nw')}
          >
            {isSelected && <span className="w-2.5 h-2.5 sm:hidden rounded-full bg-blue-500 ring-2 ring-gray-950 shadow" />}
          </div>

          {/* 4 Edges */}
          <div
            className="absolute top-2.5 bottom-2.5 -right-1 w-2.5 cursor-ew-resize z-20"
            onPointerDown={e => startResize(e, 'e')}
          />
          <div
            className="absolute top-2.5 bottom-2.5 -left-1 w-2.5 cursor-ew-resize z-20"
            onPointerDown={e => startResize(e, 'w')}
          />
          <div
            className="absolute -bottom-1 left-2.5 right-2.5 h-2.5 cursor-ns-resize z-20"
            onPointerDown={e => startResize(e, 's')}
          />
          <div
            className="absolute -top-1 left-2.5 right-2.5 h-2.5 cursor-ns-resize z-20"
            onPointerDown={e => startResize(e, 'n')}
          />
        </>
      )}
    </div>
  );
};

export default React.memo(NodeRenderer, (prevProps, nextProps) => {
  // Only re-render if the node properties we care about changed
  // (Ignoring x/y changes here lets us use direct DOM manipulation for drag without re-rendering)
  const isNodeEqual =
    prevProps.node.id === nextProps.node.id &&
    prevProps.node.type === nextProps.node.type &&
    prevProps.node.width === nextProps.node.width &&
    prevProps.node.height === nextProps.node.height &&
    prevProps.node.content === nextProps.node.content &&
    prevProps.node.status === nextProps.node.status &&
    prevProps.node.errorMessage === nextProps.node.errorMessage &&
    (prevProps.node as ImageNode).activeVariantId === (nextProps.node as ImageNode).activeVariantId &&
    (prevProps.node as ImageNode).imageEdits === (nextProps.node as ImageNode).imageEdits &&
    (prevProps.node as ImageNode).driveFileId === (nextProps.node as ImageNode).driveFileId &&
    (prevProps.node as ImageNode).originalFileName === (nextProps.node as ImageNode).originalFileName &&
    // Check if x/y changed by something OTHER than dragging (e.g. alignment or undo)
    // If we're dragging, the App component isn't passing down new x/y until pointerUp.
    // However, if the props.x/y differ, we still should render if it's a significant change.
    prevProps.node.x === nextProps.node.x &&
    prevProps.node.y === nextProps.node.y;

  return (
    isNodeEqual &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.isCut === nextProps.isCut &&
    prevProps.isDeleting === nextProps.isDeleting &&
    prevProps.isMultiSelecting === nextProps.isMultiSelecting &&
    prevProps.isSpacePressed === nextProps.isSpacePressed &&
    prevProps.isLocked === nextProps.isLocked &&
    prevProps.zoom === nextProps.zoom
  );
});
