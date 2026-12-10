import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { BoardMetadata, CanvasNode, ViewportState } from '../types';

export interface MarqueeBox {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

interface DragInfo {
  type: 'pan' | 'drag_node' | 'marquee';
  startX: number;
  startY: number;
  originX?: number;
  originY?: number;
  moved?: boolean;
  isTouchPan?: boolean;
  isTouch?: boolean;
  curX?: number;
  curY?: number;
  isShift?: boolean;
  initialSelection?: Set<string>;
  nodes?: Map<string, { x: number; y: number }>;
  currentPositions?: Map<string, { x: number; y: number }>;
}

export interface UseCanvasInteractionsOptions {
  defaultBoardId: string;
  canvasRef: RefObject<HTMLDivElement | null>;
  isProjectBusyRef: MutableRefObject<boolean>;
  isSpacePressedRef: MutableRefObject<boolean>;
  isCurrentBoardLockedRef: MutableRefObject<boolean>;
  touchCanvasModeRef: MutableRefObject<'pan' | 'select'>;
  viewRef: MutableRefObject<ViewportState>;
  currentBoardIdRef: MutableRefObject<string>;
  boardsRef: MutableRefObject<BoardMetadata[]>;
  allNodesRef: MutableRefObject<CanvasNode[]>;
  selectedNodeIdsRef: MutableRefObject<Set<string>>;
  setView: (view: ViewportState) => void;
  setViewports: React.Dispatch<React.SetStateAction<Record<string, ViewportState>>>;
  setSelectedNodeIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  setIsPanning: (panning: boolean) => void;
  setMarqueeBox: (box: MarqueeBox | null) => void;
  onOpenCanvasContextMenu: (x: number, y: number) => void;
  onCommitNodeDrag: (finalPositions: Map<string, { x: number; y: number }>) => void;
}

/**
 * Unified canvas gesture engine:
 * - Mouse/Space/Middle-click/Right-click pan & marquee box selection
 * - 60fps DOM-mutated multi-node dragging with touch 10px dead-zone & pinch snap-back
 * - 2-finger touch pinch-to-zoom & pan with capture-phase interception & ghost-pointer cleanup
 * - Touch long-press canvas context menu
 * - Native wheel zoom/pan and global outer-browser pinch-zoom prevention
 */
export function useCanvasInteractions({
  defaultBoardId,
  canvasRef,
  isProjectBusyRef,
  isSpacePressedRef,
  isCurrentBoardLockedRef,
  touchCanvasModeRef,
  viewRef,
  currentBoardIdRef,
  boardsRef,
  allNodesRef,
  selectedNodeIdsRef,
  setView,
  setViewports,
  setSelectedNodeIds,
  setIsPanning,
  setMarqueeBox,
  onOpenCanvasContextMenu,
  onCommitNodeDrag,
}: UseCanvasInteractionsOptions) {
  const activeTouchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const canvasLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const dragInfoRef = useRef<DragInfo | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const pointerPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const wheelSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCanvasLongPress = useCallback(() => {
    if (canvasLongPressTimerRef.current) {
      clearTimeout(canvasLongPressTimerRef.current);
      canvasLongPressTimerRef.current = null;
    }
    canvasLongPressOriginRef.current = null;
  }, []);

  const cancelActiveNodeDrag = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const drag = dragInfoRef.current;
    if (drag?.type === 'drag_node' && drag.nodes) {
      drag.nodes.forEach((startPos, id) => {
        const el = document.querySelector(`[data-node-id="${id}"]`) as HTMLElement | null;
        if (el) {
          el.style.transform = `translate3d(${startPos.x}px, ${startPos.y}px, 0)`;
        }
      });
    }
    dragInfoRef.current = null;
    setMarqueeBox(null);
  }, [setMarqueeBox]);

  const handleCanvasPointerDownCapture = useCallback(
    (e: React.PointerEvent) => {
      if (isProjectBusyRef.current) return;
      if ((e.target as HTMLElement)?.closest?.('[data-canvas-overlay]')) return;
      if (e.pointerType !== 'touch') return;

      // Primary touch pointer always starts a fresh 1-finger gesture; purge any stale ghosts.
      if (e.isPrimary) {
        activeTouchPointersRef.current.clear();
        pinchStateRef.current = null;
      }

      // Tapping an interactive control inside a node with no other finger down is not a canvas gesture.
      if (
        activeTouchPointersRef.current.size === 0 &&
        (e.target as HTMLElement)?.closest?.('button, a, input, textarea, select')
      ) {
        return;
      }

      activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouchPointersRef.current.size >= 2) {
        clearCanvasLongPress();
        cancelActiveNodeDrag();
        window.dispatchEvent(new CustomEvent('aimixboard:multitouch-start'));
        if (activeTouchPointersRef.current.size === 2) {
          const pts = Array.from(activeTouchPointersRef.current.values());
          pinchStateRef.current = {
            dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
            midX: (pts[0].x + pts[1].x) / 2,
            midY: (pts[0].y + pts[1].y) / 2,
          };
        }
        setIsPanning(true);
        e.stopPropagation();
      }
    },
    [isProjectBusyRef, clearCanvasLongPress, cancelActiveNodeDrag, setIsPanning]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (isProjectBusyRef.current) return;
      if ((e.target as HTMLElement)?.closest?.('[data-canvas-overlay]')) return;

      if (e.pointerType === 'touch') {
        if (e.isPrimary && !activeTouchPointersRef.current.has(e.pointerId)) {
          activeTouchPointersRef.current.clear();
          pinchStateRef.current = null;
        }
        activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchPointersRef.current.size >= 2 || pinchStateRef.current) {
          clearCanvasLongPress();
          cancelActiveNodeDrag();
          setIsPanning(true);
          return;
        }
      }

      // Pan mode with spacebar, middle mouse, or right click
      if (isSpacePressedRef.current || e.button === 1 || e.button === 2) {
        try {
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        } catch {}
        dragInfoRef.current = {
          type: 'pan',
          startX: e.clientX,
          startY: e.clientY,
        };
        setIsPanning(true);
        return;
      }

      if ((e.target as HTMLElement).closest('.node-renderer')) return;

      if (e.button === 0) {
        clearCanvasLongPress();
        if (e.pointerType === 'touch' && !isCurrentBoardLockedRef.current) {
          const startX = e.clientX;
          const startY = e.clientY;
          canvasLongPressOriginRef.current = { x: startX, y: startY };
          canvasLongPressTimerRef.current = setTimeout(() => {
            canvasLongPressTimerRef.current = null;
            canvasLongPressOriginRef.current = null;
            dragInfoRef.current = null;
            setMarqueeBox(null);
            setIsPanning(false);
            onOpenCanvasContextMenu(startX, startY);
          }, 450);
        }

        const shouldPanEmptyCanvas =
          isCurrentBoardLockedRef.current ||
          (e.pointerType === 'touch' && touchCanvasModeRef.current === 'pan');

        if (shouldPanEmptyCanvas) {
          try {
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          } catch {}
          dragInfoRef.current = {
            type: 'pan',
            startX: e.clientX,
            startY: e.clientY,
            originX: e.clientX,
            originY: e.clientY,
            moved: false,
            isTouchPan: e.pointerType === 'touch',
          };
          setIsPanning(true);
          return;
        }

        try {
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        } catch {}

        if (!e.shiftKey) {
          setSelectedNodeIds(new Set());
        }
        dragInfoRef.current = {
          type: 'marquee',
          startX: e.clientX,
          startY: e.clientY,
          curX: e.clientX,
          curY: e.clientY,
          isShift: e.shiftKey,
          initialSelection: new Set(selectedNodeIdsRef.current),
        };
        setMarqueeBox({
          startX: e.clientX,
          startY: e.clientY,
          curX: e.clientX,
          curY: e.clientY,
        });
      }
    },
    [
      isProjectBusyRef,
      isSpacePressedRef,
      isCurrentBoardLockedRef,
      touchCanvasModeRef,
      selectedNodeIdsRef,
      clearCanvasLongPress,
      cancelActiveNodeDrag,
      setIsPanning,
      setMarqueeBox,
      setSelectedNodeIds,
      onOpenCanvasContextMenu,
    ]
  );

  const handleNodeDragStart = useCallback(
    (e: React.PointerEvent, nodeId: string) => {
      if (e.pointerType === 'touch') {
        activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (activeTouchPointersRef.current.size >= 2 || pinchStateRef.current) {
          cancelActiveNodeDrag();
          setIsPanning(true);
          return;
        }
      }
      if (isSpacePressedRef.current || isCurrentBoardLockedRef.current) return;

      const currentSelected = selectedNodeIdsRef.current;
      let targetSelection: Set<string>;
      if (e.shiftKey) {
        targetSelection = new Set(currentSelected);
        if (targetSelection.has(nodeId)) {
          targetSelection.delete(nodeId);
        } else {
          targetSelection.add(nodeId);
        }
        setSelectedNodeIds(targetSelection);
      } else if (!currentSelected.has(nodeId)) {
        targetSelection = new Set([nodeId]);
        setSelectedNodeIds(targetSelection);
      } else {
        targetSelection = currentSelected;
      }

      selectedNodeIdsRef.current = targetSelection;

      const cBoardId = currentBoardIdRef.current;
      const bId = boardsRef.current[0]?.id || defaultBoardId;
      const cNodes = allNodesRef.current.filter(n => (n.boardId || bId) === cBoardId);
      const draggedNodes = cNodes.filter(n => targetSelection.has(n.id));
      const nodesMap = new Map(draggedNodes.map(n => [n.id, { x: n.x, y: n.y }]));

      dragInfoRef.current = {
        type: 'drag_node',
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        isTouch: e.pointerType === 'touch',
        nodes: nodesMap,
      };
    },
    [
      defaultBoardId,
      isSpacePressedRef,
      isCurrentBoardLockedRef,
      selectedNodeIdsRef,
      currentBoardIdRef,
      boardsRef,
      allNodesRef,
      cancelActiveNodeDrag,
      setIsPanning,
      setSelectedNodeIds,
    ]
  );

  const processPointerMove = useCallback(() => {
    rafIdRef.current = null;
    const pos = pointerPosRef.current;
    const drag = dragInfoRef.current;
    if (!pos || !drag) return;

    const dx = pos.clientX - drag.startX;
    const dy = pos.clientY - drag.startY;

    if (drag.type === 'pan') {
      if (
        drag.originX !== undefined &&
        drag.originY !== undefined &&
        Math.hypot(pos.clientX - drag.originX, pos.clientY - drag.originY) >= 6
      ) {
        drag.moved = true;
      }
      const curView = viewRef.current;
      const newView = { ...curView, x: curView.x + dx, y: curView.y + dy };
      viewRef.current = newView;
      setView(newView);
      drag.startX = pos.clientX;
      drag.startY = pos.clientY;
    } else if (drag.type === 'marquee') {
      drag.curX = pos.clientX;
      drag.curY = pos.clientY;
      setMarqueeBox({
        startX: drag.startX,
        startY: drag.startY,
        curX: pos.clientX,
        curY: pos.clientY,
      });

      if (!canvasRef.current) return;
      const rect = canvasRef.current.getBoundingClientRect();
      const sx1 = Math.min(drag.startX, pos.clientX) - rect.left;
      const sy1 = Math.min(drag.startY, pos.clientY) - rect.top;
      const sx2 = Math.max(drag.startX, pos.clientX) - rect.left;
      const sy2 = Math.max(drag.startY, pos.clientY) - rect.top;

      const curView = viewRef.current;
      const worldMinX = (sx1 - curView.x) / curView.zoom;
      const worldMinY = (sy1 - curView.y) / curView.zoom;
      const worldMaxX = (sx2 - curView.x) / curView.zoom;
      const worldMaxY = (sy2 - curView.y) / curView.zoom;

      const nextSelection = new Set<string>(drag.isShift ? drag.initialSelection : []);
      const cBoardId = currentBoardIdRef.current;
      const bId = boardsRef.current[0]?.id || defaultBoardId;
      const cNodes = allNodesRef.current.filter(n => (n.boardId || bId) === cBoardId);

      cNodes.forEach(node => {
        const nodeMaxX = node.x + node.width;
        const nodeMaxY = node.y + node.height;
        if (
          node.x <= worldMaxX &&
          nodeMaxX >= worldMinX &&
          node.y <= worldMaxY &&
          nodeMaxY >= worldMinY
        ) {
          nextSelection.add(node.id);
        }
      });

      const currentSelected = selectedNodeIdsRef.current;
      let changed = nextSelection.size !== currentSelected.size;
      if (!changed) {
        for (const id of nextSelection) {
          if (!currentSelected.has(id)) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        setSelectedNodeIds(nextSelection);
        selectedNodeIdsRef.current = nextSelection;
      }
    } else if (drag.type === 'drag_node' && drag.nodes) {
      if (pinchStateRef.current || activeTouchPointersRef.current.size >= 2) {
        return;
      }
      if (drag.isTouch && !drag.moved) {
        if (Math.hypot(dx, dy) < 10) return;
        drag.moved = true;
      }
      const curView = viewRef.current;
      const posMap = new Map<string, { x: number; y: number }>();
      drag.nodes.forEach((startPos, id) => {
        posMap.set(id, {
          x: Math.round(startPos.x + dx / curView.zoom),
          y: Math.round(startPos.y + dy / curView.zoom),
        });
      });

      posMap.forEach((p, id) => {
        const el = document.querySelector(`[data-node-id="${id}"]`) as HTMLElement | null;
        if (el) {
          el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
        }
      });
      drag.currentPositions = posMap;
    }
  }, [
    defaultBoardId,
    canvasRef,
    viewRef,
    currentBoardIdRef,
    boardsRef,
    allNodesRef,
    selectedNodeIdsRef,
    setView,
    setMarqueeBox,
    setSelectedNodeIds,
  ]);

  const handleTouchPinchMove = useCallback(
    (pointerId: number, clientX: number, clientY: number): boolean => {
      if (!activeTouchPointersRef.current.has(pointerId)) return false;
      activeTouchPointersRef.current.set(pointerId, { x: clientX, y: clientY });

      if (activeTouchPointersRef.current.size < 2 || !pinchStateRef.current || !canvasRef.current) {
        return activeTouchPointersRef.current.size >= 2;
      }

      const pts = Array.from(activeTouchPointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;

      const prev = pinchStateRef.current;
      const scale = prev.dist > 1 ? dist / prev.dist : 1;
      const curView = viewRef.current;
      const newZoom = Math.min(5, Math.max(0.1, curView.zoom * scale));
      const ratio = newZoom / curView.zoom;

      const rect = canvasRef.current.getBoundingClientRect();
      const prevRelX = prev.midX - rect.left;
      const prevRelY = prev.midY - rect.top;
      const curRelX = midX - rect.left;
      const curRelY = midY - rect.top;

      const newView: ViewportState = {
        x: curRelX - (prevRelX - curView.x) * ratio,
        y: curRelY - (prevRelY - curView.y) * ratio,
        zoom: newZoom,
      };
      viewRef.current = newView;
      setView(newView);
      pinchStateRef.current = { dist, midX, midY };
      return true;
    },
    [canvasRef, viewRef, setView]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (canvasLongPressOriginRef.current) {
        const dx = e.clientX - canvasLongPressOriginRef.current.x;
        const dy = e.clientY - canvasLongPressOriginRef.current.y;
        if (Math.hypot(dx, dy) > 8) {
          clearCanvasLongPress();
        }
      }
      if (e.pointerType === 'touch' && handleTouchPinchMove(e.pointerId, e.clientX, e.clientY)) {
        return;
      }
      if (!dragInfoRef.current) return;
      pointerPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(processPointerMove);
      }
    },
    [processPointerMove, handleTouchPinchMove, clearCanvasLongPress]
  );

  const handlePointerUp = useCallback(
    (e?: React.PointerEvent | PointerEvent) => {
      clearCanvasLongPress();
      if (e && canvasRef.current && typeof e.pointerId === 'number') {
        try {
          if (canvasRef.current.hasPointerCapture?.(e.pointerId)) {
            canvasRef.current.releasePointerCapture(e.pointerId);
          }
        } catch {}
      }

      if (e && e.pointerType === 'touch') {
        activeTouchPointersRef.current.delete(e.pointerId);
        if (pinchStateRef.current) {
          if (activeTouchPointersRef.current.size < 2) {
            pinchStateRef.current = null;
            setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: viewRef.current }));
            if (activeTouchPointersRef.current.size === 1) {
              const remaining = Array.from(activeTouchPointersRef.current.values())[0];
              dragInfoRef.current = {
                type: 'pan',
                startX: remaining.x,
                startY: remaining.y,
                originX: remaining.x,
                originY: remaining.y,
                moved: true,
                isTouchPan: true,
              };
              return;
            }
            setIsPanning(false);
            dragInfoRef.current = null;
          }
          return;
        }
      }

      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
        processPointerMove();
      }

      const lastDrag = dragInfoRef.current;
      if (lastDrag?.type === 'pan') {
        if (lastDrag.isTouchPan && !lastDrag.moved) {
          setSelectedNodeIds(new Set());
        } else {
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: viewRef.current }));
        }
      } else if (lastDrag?.type === 'drag_node' && lastDrag.currentPositions) {
        const finalPositions = lastDrag.currentPositions;
        let moved = false;
        if (lastDrag.nodes) {
          for (const [id, startPos] of lastDrag.nodes.entries()) {
            const cur = finalPositions.get(id);
            if (cur && (cur.x !== startPos.x || cur.y !== startPos.y)) {
              moved = true;
              break;
            }
          }
        }
        if (moved) {
          onCommitNodeDrag(finalPositions);
        }
      }

      dragInfoRef.current = null;
      setMarqueeBox(null);
      setIsPanning(false);
      canvasRef.current?.classList.remove('cursor-grabbing');
    },
    [
      canvasRef,
      currentBoardIdRef,
      viewRef,
      clearCanvasLongPress,
      processPointerMove,
      setViewports,
      setSelectedNodeIds,
      setMarqueeBox,
      setIsPanning,
      onCommitNodeDrag,
    ]
  );

  // Global pointer & OS touch lifecycle listeners
  useEffect(() => {
    const handleGlobalPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && handleTouchPinchMove(e.pointerId, e.clientX, e.clientY)) {
        return;
      }
      if (!dragInfoRef.current) return;
      pointerPosRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(processPointerMove);
      }
    };
    const handleGlobalPointerUp = (e: PointerEvent) => {
      if (dragInfoRef.current || pinchStateRef.current || activeTouchPointersRef.current.has(e.pointerId)) {
        handlePointerUp(e);
      }
    };
    const clearAllTouchPointers = () => {
      activeTouchPointersRef.current.clear();
      pinchStateRef.current = null;
    };
    const handleGlobalTouchEndOrCancel = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        activeTouchPointersRef.current.clear();
        if (pinchStateRef.current) {
          pinchStateRef.current = null;
          setIsPanning(false);
          dragInfoRef.current = null;
        }
      }
    };
    const handleGlobalTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1 && activeTouchPointersRef.current.size > 1) {
        const entries = Array.from(activeTouchPointersRef.current.entries());
        const latest = entries[entries.length - 1];
        activeTouchPointersRef.current.clear();
        if (latest) activeTouchPointersRef.current.set(latest[0], latest[1]);
        pinchStateRef.current = null;
      }
    };

    window.addEventListener('pointermove', handleGlobalPointerMove, { passive: true });
    window.addEventListener('pointerup', handleGlobalPointerUp);
    window.addEventListener('pointercancel', handleGlobalPointerUp);
    window.addEventListener('touchstart', handleGlobalTouchStart, { passive: true, capture: true });
    window.addEventListener('touchend', handleGlobalTouchEndOrCancel, { passive: true, capture: true });
    window.addEventListener('touchcancel', handleGlobalTouchEndOrCancel, { passive: true, capture: true });
    window.addEventListener('blur', clearAllTouchPointers);
    document.addEventListener('visibilitychange', clearAllTouchPointers);
    return () => {
      window.removeEventListener('pointermove', handleGlobalPointerMove);
      window.removeEventListener('pointerup', handleGlobalPointerUp);
      window.removeEventListener('pointercancel', handleGlobalPointerUp);
      window.removeEventListener('touchstart', handleGlobalTouchStart, true);
      window.removeEventListener('touchend', handleGlobalTouchEndOrCancel, true);
      window.removeEventListener('touchcancel', handleGlobalTouchEndOrCancel, true);
      window.removeEventListener('blur', clearAllTouchPointers);
      document.removeEventListener('visibilitychange', clearAllTouchPointers);
    };
  }, [processPointerMove, handlePointerUp, handleTouchPinchMove, setIsPanning]);

  // Native wheel zoom & trackpad pan (passive: false so browser zoom is prevented)
  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;

    const handleCanvasWheel = (e: WheelEvent) => {
      e.preventDefault();
      const isPinchOrCtrl = e.ctrlKey || e.metaKey;

      if (isPinchOrCtrl) {
        const normalizedDelta = Math.max(-80, Math.min(80, e.deltaY));
        const zoomFactor = Math.exp(-normalizedDelta * 0.003);
        const curView = viewRef.current;
        const newZoom = Math.max(0.1, Math.min(5, curView.zoom * zoomFactor));

        const rect = canvasEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        const worldX = (mouseX - curView.x) / curView.zoom;
        const worldY = (mouseY - curView.y) / curView.zoom;

        const newView = {
          x: mouseX - worldX * newZoom,
          y: mouseY - worldY * newZoom,
          zoom: newZoom,
        };
        viewRef.current = newView;
        setView(newView);

        if (wheelSaveTimerRef.current) clearTimeout(wheelSaveTimerRef.current);
        wheelSaveTimerRef.current = setTimeout(() => {
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
        }, 150);
      } else {
        let dx = -e.deltaX;
        let dy = -e.deltaY;
        if (e.shiftKey && dx === 0) {
          dx = -e.deltaY;
          dy = 0;
        }
        const curView = viewRef.current;
        const newView = { ...curView, x: curView.x + dx, y: curView.y + dy };
        viewRef.current = newView;
        setView(newView);

        if (wheelSaveTimerRef.current) clearTimeout(wheelSaveTimerRef.current);
        wheelSaveTimerRef.current = setTimeout(() => {
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
        }, 150);
      }
    };

    canvasEl.addEventListener('wheel', handleCanvasWheel, { passive: false });
    return () => {
      canvasEl.removeEventListener('wheel', handleCanvasWheel);
    };
  }, [canvasRef, viewRef, currentBoardIdRef, setView, setViewports]);

  // Prevent outer browser UI zoom on Ctrl/Cmd+wheel and Safari gestures
  useEffect(() => {
    const handleGlobalWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    };
    const preventGesture = (e: Event) => {
      e.preventDefault();
    };

    window.addEventListener('wheel', handleGlobalWheel, { passive: false });
    document.addEventListener('gesturestart', preventGesture, { passive: false });
    document.addEventListener('gesturechange', preventGesture, { passive: false });
    document.addEventListener('gestureend', preventGesture, { passive: false });
    return () => {
      window.removeEventListener('wheel', handleGlobalWheel);
      document.removeEventListener('gesturestart', preventGesture);
      document.removeEventListener('gesturechange', preventGesture);
      document.removeEventListener('gestureend', preventGesture);
    };
  }, []);

  return {
    handleCanvasPointerDownCapture,
    handlePointerDown,
    handleNodeDragStart,
    handlePointerMove,
    handlePointerUp,
    isPanDragging: () => dragInfoRef.current?.type === 'pan',
  };
}
