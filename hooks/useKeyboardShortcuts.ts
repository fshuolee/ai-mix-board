import { useEffect, useRef, type MutableRefObject } from 'react';
import type { CanvasNode, ViewportState } from '../types';
import { isAnyModalOpen as isAnySharedModalOpen } from '../components/ui/Modal';

export interface UseKeyboardShortcutsOptions {
  isAnyLocalModalOpen: boolean;
  isContextMenuOpen: boolean;
  isCurrentBoardLockedRef: MutableRefObject<boolean>;
  isSpacePressedRef: MutableRefObject<boolean>;
  isPanDragging: () => boolean;
  selectedNodeIds: Set<string>;
  currentBoardNodes: CanvasNode[];
  viewRef: MutableRefObject<ViewportState>;
  currentBoardIdRef: MutableRefObject<string>;
  setIsSpacePressed: (value: boolean) => void;
  setIsPanning: (value: boolean) => void;
  setView: (view: ViewportState) => void;
  setViewports: React.Dispatch<React.SetStateAction<Record<string, ViewportState>>>;
  setSelectedNodeIds: (ids: Set<string>) => void;
  onToggleLockSession: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleInspector: () => void;
  onExecute: () => void;
  onDuplicateNode: (node: CanvasNode) => void;
  onCut: () => void;
  onCopy: () => void;
  onDeleteNodes: (ids: string[]) => void;
  onFitToView: () => void;
  onCloseContextMenu: () => void;
  onEscapeClearSelection: () => void;
  onAutoArrangeSelected: () => void;
  onPaste: (e: ClipboardEvent) => void;
}

/**
 * Global keyboard shortcuts and clipboard paste listener for the infinite canvas.
 * Uses a latest-options ref so window listeners stay stably attached without thrashing on every selection change.
 */
export function useKeyboardShortcuts(options: UseKeyboardShortcutsOptions): void {
  const latestRef = useRef(options);
  latestRef.current = options;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const opts = latestRef.current;
      const activeTag = document.activeElement?.tagName;
      const isInputActive =
        activeTag === 'TEXTAREA' ||
        activeTag === 'INPUT' ||
        (document.activeElement as HTMLElement)?.isContentEditable;

      // Dialogs own the keyboard while open (Modal handles Escape / Tab itself).
      if (opts.isAnyLocalModalOpen || isAnySharedModalOpen()) return;

      const keyLower = e.key.toLowerCase();

      // Toggle Censored Lock / Unlock with Alt+L or Cmd+Shift+L
      if ((e.altKey && keyLower === 'l') || ((e.metaKey || e.ctrlKey) && e.shiftKey && keyLower === 'l')) {
        e.preventDefault();
        opts.onToggleLockSession();
        return;
      }

      // Block modification shortcuts while a sensitive board is locked
      if (opts.isCurrentBoardLockedRef.current) {
        if (
          ((e.metaKey || e.ctrlKey) && ['z', 'y', 'd', 'x', 'c', 'v', 'a'].includes(keyLower)) ||
          e.key === 'Delete' ||
          e.key === 'Backspace' ||
          (e.key === 'Enter' && e.shiftKey) ||
          (e.altKey && keyLower === 'g')
        ) {
          e.preventDefault();
          return;
        }
      }

      // Space key for pan mode
      if (e.code === 'Space' && !isInputActive) {
        e.preventDefault();
        if (!opts.isSpacePressedRef.current) {
          opts.isSpacePressedRef.current = true;
          opts.setIsSpacePressed(true);
        }
        return;
      }

      // Undo (Cmd/Ctrl + Z)
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && keyLower === 'z') {
        if (!isInputActive) {
          e.preventDefault();
          opts.onUndo();
          return;
        }
      }

      // Redo (Cmd/Ctrl + Shift + Z or Ctrl + Y)
      if (((e.metaKey || e.ctrlKey) && e.shiftKey && keyLower === 'z') || (!e.metaKey && e.ctrlKey && keyLower === 'y')) {
        if (!isInputActive) {
          e.preventDefault();
          opts.onRedo();
          return;
        }
      }

      // Toggle Inspector (Cmd/Ctrl + I)
      if ((e.metaKey || e.ctrlKey) && keyLower === 'i') {
        if (!isInputActive) {
          e.preventDefault();
          opts.onToggleInspector();
          return;
        }
      }

      // Execute generation (Shift/Cmd/Ctrl + Enter)
      if (e.key === 'Enter' && (e.shiftKey || e.metaKey || e.ctrlKey)) {
        if (opts.selectedNodeIds.size > 0) {
          e.preventDefault();
          opts.onExecute();
          return;
        }
      }

      // Duplicate selected (Cmd/Ctrl + D)
      if ((e.metaKey || e.ctrlKey) && keyLower === 'd') {
        e.preventDefault();
        const selected = opts.currentBoardNodes.filter(n => opts.selectedNodeIds.has(n.id));
        selected.forEach(node => opts.onDuplicateNode(node));
      }

      // Cut (Cmd/Ctrl + X)
      if ((e.metaKey || e.ctrlKey) && keyLower === 'x') {
        if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
        e.preventDefault();
        opts.onCut();
      }

      // Copy (Cmd/Ctrl + C)
      if ((e.metaKey || e.ctrlKey) && keyLower === 'c') {
        if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
        opts.onCopy();
      }

      // Delete (Delete / Backspace)
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
        if (opts.selectedNodeIds.size > 0) {
          opts.onDeleteNodes(Array.from(opts.selectedNodeIds));
        }
      }

      // Fit to View (F or Shift+1)
      if ((e.shiftKey && e.key === '!') || (keyLower === 'f' && !e.metaKey && !e.ctrlKey)) {
        if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
        e.preventDefault();
        opts.onFitToView();
      }

      // Zoom in / out / reset (Cmd/Ctrl + '+', '-', '0')
      if ((e.metaKey || e.ctrlKey) && !isInputActive) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          const newView = { ...opts.viewRef.current, zoom: Math.min(5, opts.viewRef.current.zoom * 1.2) };
          opts.viewRef.current = newView;
          opts.setView(newView);
          opts.setViewports(prev => ({ ...prev, [opts.currentBoardIdRef.current]: newView }));
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          const newView = { ...opts.viewRef.current, zoom: Math.max(0.1, opts.viewRef.current.zoom / 1.2) };
          opts.viewRef.current = newView;
          opts.setView(newView);
          opts.setViewports(prev => ({ ...prev, [opts.currentBoardIdRef.current]: newView }));
        } else if (e.key === '0') {
          e.preventDefault();
          const newView = { ...opts.viewRef.current, zoom: 1 };
          opts.viewRef.current = newView;
          opts.setView(newView);
          opts.setViewports(prev => ({ ...prev, [opts.currentBoardIdRef.current]: newView }));
        }
      }

      // Select All (Cmd/Ctrl + A)
      if ((e.metaKey || e.ctrlKey) && keyLower === 'a') {
        if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
        e.preventDefault();
        opts.setSelectedNodeIds(new Set(opts.currentBoardNodes.map(n => n.id)));
      }

      // Escape: close context menu or clear selection/cut state
      if (e.key === 'Escape') {
        if (opts.isContextMenuOpen) {
          opts.onCloseContextMenu();
          return;
        }
        opts.onEscapeClearSelection();
      }

      // Auto Arrange (Alt+G)
      if (e.altKey && keyLower === 'g') {
        if (activeTag === 'TEXTAREA' || activeTag === 'INPUT') return;
        e.preventDefault();
        opts.onAutoArrangeSelected();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const opts = latestRef.current;
      if (e.code === 'Space') {
        opts.isSpacePressedRef.current = false;
        opts.setIsSpacePressed(false);
        if (!opts.isPanDragging()) {
          opts.setIsPanning(false);
        }
      }
    };

    const handleBlur = () => {
      const opts = latestRef.current;
      opts.isSpacePressedRef.current = false;
      opts.setIsSpacePressed(false);
      opts.setIsPanning(false);
    };

    const handlePasteEvent = (e: ClipboardEvent) => {
      latestRef.current.onPaste(e);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('paste', handlePasteEvent);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('paste', handlePasteEvent);
    };
  }, []);
}
