import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, ChevronLeft, ChevronRight, ChevronUp, ChevronDown, Loader2 } from 'lucide-react';
import type { CanvasNode, ImageNode } from '../types';
import { buildMediaFeedGroups, findFeedPosition, MediaFeedSlide } from '../utils/mediaFeed';
import { nodeObjectUrlCache } from './NodeRenderer';
import { getImage } from '../services/dbService';
import { getAssetBlobFromDrive } from '../services/googleDriveService';
import { getAccessToken } from '../services/googleAuthService';
import { fetchImageBlob } from '../services/atlasCloudService';
import { loadNodeImage } from '../services/imageInputService';
import { hasImageEdits, renderEditedImage } from '../utils/imageEditing';

export interface MediaViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  nodes: CanvasNode[];
  initialNodeId?: string | null;
  isLocked?: boolean;
}

async function resolveSlideAssetUrl(slide: MediaFeedSlide): Promise<string | null> {
  const targetId = slide.driveFileId || slide.content || slide.nodeId;
  const cached =
    nodeObjectUrlCache.get(targetId) ||
    (slide.content && nodeObjectUrlCache.get(slide.content)) ||
    (slide.variantId && nodeObjectUrlCache.get(slide.variantId));
  if (cached) return cached;

  if (
    targetId.startsWith('http://') ||
    targetId.startsWith('https://') ||
    targetId.startsWith('data:')
  ) {
    if (!targetId.includes('drive.google.com/file/')) {
      nodeObjectUrlCache.set(targetId, targetId);
      return targetId;
    }
  }

  let blob = await getImage(targetId);
  if (!blob && slide.driveFileId && slide.driveFileId !== targetId) {
    blob = await getImage(slide.driveFileId);
  }
  if (!blob && slide.content && slide.content !== targetId) {
    blob = await getImage(slide.content);
  }
  if (!blob && slide.variantId && slide.variantId !== targetId) {
    blob = await getImage(slide.variantId);
  }

  const token = getAccessToken();
  if (!blob && token && slide.driveFileId) {
    blob = await getAssetBlobFromDrive(token, slide.driveFileId);
  }
  if (!blob && token && slide.content && slide.content !== slide.driveFileId) {
    blob = await getAssetBlobFromDrive(token, slide.content);
  }

  if (blob) {
    const url = URL.createObjectURL(blob);
    nodeObjectUrlCache.set(targetId, url);
    if (slide.driveFileId && slide.driveFileId !== targetId) {
      nodeObjectUrlCache.set(slide.driveFileId, url);
    }
    return url;
  }

  if (
    slide.content &&
    (slide.content.startsWith('http://') ||
      slide.content.startsWith('https://') ||
      slide.content.startsWith('data:')) &&
    !slide.content.includes('drive.google.com/file/')
  ) {
    nodeObjectUrlCache.set(targetId, slide.content);
    return slide.content;
  }

  return null;
}

export const MediaViewerModal: React.FC<MediaViewerModalProps> = ({
  isOpen,
  onClose,
  nodes,
  initialNodeId,
  isLocked = false,
}) => {
  const groups = useMemo(() => buildMediaFeedGroups(nodes), [nodes]);
  const [groupIndex, setGroupIndex] = useState(0);
  const [slideIndex, setSlideIndex] = useState(0);

  // Zoom & Pan state for the active media
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ dist: number; startZoom: number; midX: number; midY: number; startPanX: number; startPanY: number } | null>(null);
  const swipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    axis: 'x' | 'y' | null;
    isZoomPan: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number }>({ time: 0, x: 0, y: 0 });

  // Reset position when opened
  useEffect(() => {
    if (!isOpen) return;
    const pos = findFeedPosition(groups, initialNodeId);
    setGroupIndex(pos.groupIndex);
    setSlideIndex(pos.slideIndex);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragOffset({ x: 0, y: 0 });
  }, [isOpen, initialNodeId, groups]);

  // Immediately close if protected board locks
  useEffect(() => {
    if (isOpen && isLocked) {
      onClose();
    }
  }, [isOpen, isLocked, onClose]);

  const safeGroupIdx = Math.min(groupIndex, Math.max(0, groups.length - 1));
  const currentGroup = groups[safeGroupIdx] || null;
  const safeSlideIdx = currentGroup
    ? Math.min(slideIndex, Math.max(0, currentGroup.slides.length - 1))
    : 0;
  const currentSlide = currentGroup?.slides[safeSlideIdx] || null;

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragOffset({ x: 0, y: 0 });
  }, []);

  const goHorizontal = useCallback(
    (delta: number) => {
      if (!currentGroup) return;
      const next = safeSlideIdx + delta;
      if (next >= 0 && next < currentGroup.slides.length) {
        setSlideIndex(next);
        resetZoom();
      }
    },
    [currentGroup, safeSlideIdx, resetZoom]
  );

  const goVertical = useCallback(
    (delta: number) => {
      const next = safeGroupIdx + delta;
      if (next >= 0 && next < groups.length) {
        setGroupIndex(next);
        setSlideIndex(0);
        resetZoom();
      }
    },
    [groups.length, safeGroupIdx, resetZoom]
  );

  // Load current slide media (including non-destructive image edits if present)
  useEffect(() => {
    if (!isOpen || !currentSlide) {
      setMediaUrl(null);
      return;
    }
    let cancelled = false;
    let editedObjectUrl: string | undefined;
    let releaseSource: (() => void) | undefined;

    setIsLoadingMedia(true);
    resolveSlideAssetUrl(currentSlide)
      .then(async baseUrl => {
        if (cancelled) return;
        if (!baseUrl) {
          setMediaUrl(null);
          setIsLoadingMedia(false);
          return;
        }
        if (currentSlide.type === 'image' && hasImageEdits(currentSlide.imageEdits)) {
          try {
            const loaded = await loadNodeImage(
              currentSlide.node as ImageNode,
              baseUrl,
              fetchImageBlob
            );
            if (cancelled) {
              loaded.release();
              return;
            }
            releaseSource = loaded.release;
            const canvas = renderEditedImage(loaded.image, currentSlide.imageEdits);
            const blob = await new Promise<Blob | null>(resolve =>
              canvas.toBlob(b => resolve(b), 'image/png')
            );
            if (cancelled) return;
            if (blob) {
              editedObjectUrl = URL.createObjectURL(blob);
              setMediaUrl(editedObjectUrl);
              setIsLoadingMedia(false);
              return;
            }
          } catch {
            // Fall back to baseUrl if edit composite fails
          }
        }
        setMediaUrl(baseUrl);
        setIsLoadingMedia(false);
      })
      .catch(() => {
        if (!cancelled) {
          setMediaUrl(null);
          setIsLoadingMedia(false);
        }
      });

    // Preload immediate neighbors in background for instant swipe feel
    const neighbors: MediaFeedSlide[] = [];
    if (currentGroup) {
      if (currentGroup.slides[safeSlideIdx + 1]) neighbors.push(currentGroup.slides[safeSlideIdx + 1]);
      if (currentGroup.slides[safeSlideIdx - 1]) neighbors.push(currentGroup.slides[safeSlideIdx - 1]);
    }
    if (groups[safeGroupIdx + 1]?.slides[0]) neighbors.push(groups[safeGroupIdx + 1].slides[0]);
    if (groups[safeGroupIdx - 1]?.slides[0]) neighbors.push(groups[safeGroupIdx - 1].slides[0]);
    neighbors.forEach(s => {
      void resolveSlideAssetUrl(s).catch(() => {});
    });

    return () => {
      cancelled = true;
      releaseSource?.();
      if (editedObjectUrl) URL.revokeObjectURL(editedObjectUrl);
    };
  }, [isOpen, currentSlide, currentGroup, safeSlideIdx, groups, safeGroupIdx]);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goHorizontal(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goHorizontal(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        goVertical(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        goVertical(1);
      } else if (e.key === '0') {
        resetZoom();
      } else if (e.key === '+' || e.key === '=') {
        setZoom(z => Math.min(5, +(z * 1.25).toFixed(2)));
      } else if (e.key === '-') {
        setZoom(z => {
          const next = Math.max(1, +(z / 1.25).toFixed(2));
          if (next <= 1.01) setPan({ x: 0, y: 0 });
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose, goHorizontal, goVertical, resetZoom]);

  // Native wheel zoom (passive: false)
  useEffect(() => {
    const el = stageRef.current;
    if (!isOpen || !el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = -e.deltaY;
      const factor = delta > 0 ? 1.12 : 1 / 1.12;
      setZoom(prev => {
        const next = Math.min(5, Math.max(1, +(prev * factor).toFixed(3)));
        if (next <= 1.01) {
          setPan({ x: 0, y: 0 });
          return 1;
        }
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isOpen]);

  const toggleDoubleTapZoom = useCallback(
    (clientX: number, clientY: number) => {
      if (zoom > 1.05) {
        resetZoom();
      } else {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const targetZoom = 2.5;
        // Center zoom smoothly toward tap point
        const offsetX = (vw / 2 - clientX) * (targetZoom - 1) * 0.6;
        const offsetY = (vh / 2 - clientY) * (targetZoom - 1) * 0.6;
        setZoom(targetZoom);
        setPan({ x: offsetX, y: offsetY });
      }
    },
    [zoom, resetZoom]
  );

  const handlePointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement)?.closest?.('button')) return;
    // Allow native video controls in bottom 52px of video element
    if (e.target instanceof HTMLVideoElement) {
      const rect = e.target.getBoundingClientRect();
      if (e.clientY >= rect.bottom - 52) return;
    }

    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      pinchRef.current = {
        dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
        startZoom: zoom,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      swipeRef.current = null;
      setDragOffset({ x: 0, y: 0 });
      return;
    }

    if (activePointersRef.current.size === 1) {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {}
      swipeRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
        axis: null,
        isZoomPan: zoom > 1.01,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // 2-finger pinch zoom & pan
    if (activePointersRef.current.size >= 2 && pinchRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const scale = pinchRef.current.dist > 1 ? dist / pinchRef.current.dist : 1;
      const nextZoom = Math.min(5, Math.max(1, pinchRef.current.startZoom * scale));
      setZoom(nextZoom);
      if (nextZoom <= 1.01) {
        setPan({ x: 0, y: 0 });
      } else {
        setPan({
          x: pinchRef.current.startPanX + (midX - pinchRef.current.midX),
          y: pinchRef.current.startPanY + (midY - pinchRef.current.midY),
        });
      }
      return;
    }

    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== e.pointerId) return;
    const dx = e.clientX - swipe.startX;
    const dy = e.clientY - swipe.startY;

    if (swipe.isZoomPan) {
      const maxPanX = (window.innerWidth * (zoom - 1)) / 2 + 80;
      const maxPanY = (window.innerHeight * (zoom - 1)) / 2 + 80;
      setPan({
        x: Math.max(-maxPanX, Math.min(maxPanX, swipe.startPanX + dx)),
        y: Math.max(-maxPanY, Math.min(maxPanY, swipe.startPanY + dy)),
      });
      return;
    }

    if (!swipe.axis && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      swipe.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    }

    if (swipe.axis === 'x') {
      const atEdge =
        (dx > 0 && safeSlideIdx === 0) ||
        (dx < 0 && (!currentGroup || safeSlideIdx >= currentGroup.slides.length - 1));
      setDragOffset({ x: atEdge ? dx * 0.25 : dx, y: 0 });
    } else if (swipe.axis === 'y') {
      const atEdge =
        (dy > 0 && safeGroupIdx === 0) || (dy < 0 && safeGroupIdx >= groups.length - 1);
      setDragOffset({ x: 0, y: atEdge ? dy * 0.25 : dy });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    activePointersRef.current.delete(e.pointerId);
    try {
      if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      }
    } catch {}

    if (pinchRef.current) {
      if (activePointersRef.current.size < 2) {
        pinchRef.current = null;
        if (zoom <= 1.05) resetZoom();
      }
      return;
    }

    const swipe = swipeRef.current;
    swipeRef.current = null;
    if (!swipe || swipe.pointerId !== e.pointerId) return;

    const dx = e.clientX - swipe.startX;
    const dy = e.clientY - swipe.startY;
    const dist = Math.hypot(dx, dy);

    // Double-tap / double-click detection for zoom toggle
    if (dist < 8 && currentSlide?.type === 'image') {
      const now = Date.now();
      const prev = lastTapRef.current;
      if (now - prev.time < 300 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 36) {
        lastTapRef.current = { time: 0, x: 0, y: 0 };
        toggleDoubleTapZoom(e.clientX, e.clientY);
      } else {
        lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      }
      setDragOffset({ x: 0, y: 0 });
      return;
    }

    if (!swipe.isZoomPan) {
      const threshold = 55;
      if (swipe.axis === 'x' && Math.abs(dx) > threshold) {
        goHorizontal(dx < 0 ? 1 : -1);
      } else if (swipe.axis === 'y' && Math.abs(dy) > threshold) {
        goVertical(dy < 0 ? 1 : -1);
      }
    }
    setDragOffset({ x: 0, y: 0 });
  };

  if (!isOpen || isLocked || !currentSlide || !currentGroup) return null;

  const hasPrevH = safeSlideIdx > 0;
  const hasNextH = safeSlideIdx < currentGroup.slides.length - 1;
  const hasPrevV = safeGroupIdx > 0;
  const hasNextV = safeGroupIdx < groups.length - 1;

  return createPortal(
    <div
      ref={stageRef}
      role="dialog"
      aria-modal="true"
      aria-label="純看圖檢視模式"
      data-testid="media-viewer-modal"
      className="fixed inset-0 z-[var(--z-modal)] bg-black flex items-center justify-center overflow-hidden select-none touch-none animate-fadeIn"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Top-Right Minimal Close Button */}
      <button
        type="button"
        onClick={onClose}
        aria-label="關閉全螢幕檢視"
        className="fixed top-[calc(0.75rem+var(--safe-area-top))] right-3 z-30 p-2.5 rounded-full bg-black/55 hover:bg-white/15 text-white/90 hover:text-white border border-white/15 backdrop-blur-md transition-colors cursor-pointer"
      >
        <X className="w-5 h-5" />
      </button>

      {/* Subtle Vertical Group Counter (Top-Left, only when > 1 source groups) */}
      {groups.length > 1 && (
        <div className="fixed top-[calc(1rem+var(--safe-area-top))] left-3 z-30 px-2.5 py-1 rounded-full bg-black/50 border border-white/10 text-[11px] font-mono text-white/75 backdrop-blur-md pointer-events-none">
          {safeGroupIdx + 1} / {groups.length}
        </div>
      )}

      {/* Desktop Navigation Arrows (Minimal, hover-visible) */}
      {hasPrevH && (
        <button
          type="button"
          onClick={() => goHorizontal(-1)}
          aria-label="上一張相關結果"
          className="hidden md:flex fixed left-4 top-1/2 -translate-y-1/2 z-30 p-2.5 rounded-full bg-black/45 hover:bg-white/15 text-white/75 hover:text-white border border-white/10 backdrop-blur-md transition-all cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}
      {hasNextH && (
        <button
          type="button"
          onClick={() => goHorizontal(1)}
          aria-label="下一張相關結果"
          className="hidden md:flex fixed right-4 top-1/2 -translate-y-1/2 z-30 p-2.5 rounded-full bg-black/45 hover:bg-white/15 text-white/75 hover:text-white border border-white/10 backdrop-blur-md transition-all cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}
      {hasPrevV && (
        <button
          type="button"
          onClick={() => goVertical(-1)}
          aria-label="上一組來源"
          className="hidden md:flex fixed top-4 left-1/2 -translate-x-1/2 z-30 p-2 rounded-full bg-black/45 hover:bg-white/15 text-white/70 hover:text-white border border-white/10 backdrop-blur-md transition-all cursor-pointer"
        >
          <ChevronUp className="w-5 h-5" />
        </button>
      )}
      {hasNextV && (
        <button
          type="button"
          onClick={() => goVertical(1)}
          aria-label="下一組來源"
          className="hidden md:flex fixed bottom-10 left-1/2 -translate-x-1/2 z-30 p-2 rounded-full bg-black/45 hover:bg-white/15 text-white/70 hover:text-white border border-white/10 backdrop-blur-md transition-all cursor-pointer"
        >
          <ChevronDown className="w-5 h-5" />
        </button>
      )}

      {/* Pure Full-Screen Media Asset */}
      <div
        className="w-full h-full flex items-center justify-center"
        style={{
          transform: `translate3d(${pan.x + dragOffset.x}px, ${pan.y + dragOffset.y}px, 0) scale(${zoom})`,
          transition: dragOffset.x === 0 && dragOffset.y === 0 && !pinchRef.current && !swipeRef.current
            ? 'transform 0.18s cubic-bezier(0.22, 1, 0.36, 1)'
            : 'none',
          willChange: 'transform',
        }}
      >
        {isLoadingMedia ? (
          <Loader2 className="w-8 h-8 animate-spin text-white/60" />
        ) : mediaUrl ? (
          currentSlide.type === 'video' ? (
            <video
              key={currentSlide.key}
              src={mediaUrl}
              controls
              playsInline
              loop
              className="max-w-full max-h-full object-contain"
            />
          ) : (
            <img
              key={currentSlide.key}
              src={mediaUrl}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-full object-contain pointer-events-none"
            />
          )
        ) : (
          <div className="w-12 h-12 rounded-full border border-white/15 bg-white/5" />
        )}
      </div>

      {/* Instagram-Style Carousel Dots (Bottom Center, ONLY when group has > 1 horizontal slide) */}
      {currentGroup.slides.length > 1 && (
        <div className="fixed bottom-[calc(1rem+var(--safe-area-bottom))] left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/50 backdrop-blur-md border border-white/10">
          {currentGroup.slides.length <= 9 ? (
            currentGroup.slides.map((s, idx) => (
              <button
                key={s.key}
                type="button"
                onClick={() => {
                  setSlideIndex(idx);
                  resetZoom();
                }}
                aria-label={`第 ${idx + 1} 張`}
                className={`rounded-full transition-all cursor-pointer ${
                  idx === safeSlideIdx
                    ? 'w-2 h-2 bg-white'
                    : 'w-1.5 h-1.5 bg-white/35 hover:bg-white/60'
                }`}
              />
            ))
          ) : (
            <span className="text-[11px] font-mono text-white/85">
              {safeSlideIdx + 1} / {currentGroup.slides.length}
            </span>
          )}
        </div>
      )}
    </div>,
    document.body
  );
};

export default MediaViewerModal;
