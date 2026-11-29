import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Layers,
  Plus,
  MoreVertical,
  Edit2,
  Trash2,
  Check,
  X,
  LayoutGrid,
  ChevronLeft,
  ChevronRight,
  Search,
  ListFilter,
  Lock,
  Unlock,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import { BoardMetadata, CanvasNode } from '../types';
import { t, Locale } from '../services/i18n';
import { useConfirm } from './ui/ConfirmDialog';

const TAB_SCROLL_CONFIG = {
  edgeTolerance: 2,
  buttonViewportFraction: 0.8,
  normalLineHeightMultiplier: 1.2,
} as const;

interface BoardTabsProps {
  boards: BoardMetadata[];
  activeBoardId: string;
  onSelectBoard: (boardId: string) => void;
  onAddBoard: (name?: string) => void;
  onRenameBoard: (boardId: string, newName: string) => void;
  onDeleteBoard: (boardId: string) => void;
  onToggleCensoredBoard?: (boardId: string) => void;
  isCensoredUnlocked?: boolean;
  onToggleLockSession?: () => void;
  allNodes: CanvasNode[];
  disabled?: boolean;
  locale?: Locale;
  /** When true, BoardTabs flows inside an external bottom dock instead of positioning itself absolutely. */
  embedded?: boolean;
}

const BoardTabs: React.FC<BoardTabsProps> = ({
  boards,
  activeBoardId,
  onSelectBoard,
  onAddBoard,
  onRenameBoard,
  onDeleteBoard,
  onToggleCensoredBoard,
  isCensoredUnlocked = false,
  onToggleLockSession,
  allNodes,
  disabled = false,
  locale = 'zh-TW',
  embedded = false,
}) => {
  const [editingBoardId, setEditingBoardId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const confirm = useConfirm();
  const [menuState, setMenuState] = useState<{
    board: BoardMetadata;
    bottom: number;
    left: number;
  } | null>(null);
  const [isOverviewOpen, setIsOverviewOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const editInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const overviewRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const tabsContentRef = useRef<HTMLDivElement>(null);
  const scrollTargetRef = useRef<number | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    if (editingBoardId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingBoardId]);

  // Check scroll bounds
  const updateScrollBounds = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      setCanScrollLeft(el.scrollLeft > TAB_SCROLL_CONFIG.edgeTolerance);
      setCanScrollRight(el.scrollLeft < maxScroll - TAB_SCROLL_CONFIG.edgeTolerance);
      if (
        scrollTargetRef.current !== null &&
        Math.abs(el.scrollLeft - scrollTargetRef.current) <= TAB_SCROLL_CONFIG.edgeTolerance
      ) {
        scrollTargetRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    updateScrollBounds();
    // Observe both the viewport and intrinsic tab width (rename, counts, resize).
    const observer = new ResizeObserver(updateScrollBounds);
    if (scrollContainerRef.current) observer.observe(scrollContainerRef.current);
    if (tabsContentRef.current) observer.observe(tabsContentRef.current);
    return () => observer.disconnect();
  }, [updateScrollBounds]);

  // Auto-scroll active board into view
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (el) {
      const activeElement = el.querySelector(`[data-board-tab-id="${CSS.escape(activeBoardId)}"]`) as HTMLElement;
      if (activeElement) {
        // Reveal only within this strip; scrollIntoView can also move its ancestors.
        const viewport = el.getBoundingClientRect();
        const tab = activeElement.getBoundingClientRect();
        const delta = tab.left < viewport.left ? tab.left - viewport.left
          : tab.right > viewport.right ? tab.right - viewport.right : 0;
        if (delta) el.scrollBy({ left: delta, behavior: 'smooth' });
      }
    }
    updateScrollBounds();
  }, [activeBoardId, updateScrollBounds]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      // Consume the native event once. Instant movement preserves every trackpad
      // delta instead of restarting a CSS smooth animation for every wheel event.
      event.preventDefault();
      event.stopPropagation();
      scrollTargetRef.current = null;
      let unit = 1;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
        const style = getComputedStyle(el);
        unit = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * TAB_SCROLL_CONFIG.normalLineHeightMultiplier;
      } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
        unit = el.clientWidth;
      }
      el.scrollBy({ left: delta * unit, behavior: 'instant' });
    };
    // React wheel listeners are passive, so cancellation must use a native listener.
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const handleOpenMenu = (board: BoardMetadata, targetEl: HTMLElement) => {
    if (menuState?.board.id === board.id) {
      setMenuState(null);
      return;
    }
    const rect = targetEl.getBoundingClientRect();
    const menuWidth = 190;
    // Calculate distance from bottom of screen to top of target element
    const bottom = Math.max(16, window.innerHeight - rect.top + 8);
    let left = rect.left;
    if (left + menuWidth > window.innerWidth - 16) {
      left = window.innerWidth - menuWidth - 16;
    }
    if (left < 16) {
      left = 16;
    }
    setMenuState({
      board,
      bottom,
      left,
    });
  };

  // Close context menu & overview on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current && menuRef.current.contains(target)) {
        return;
      }
      const isTrigger = (target as HTMLElement)?.closest?.('[data-board-menu-trigger]');
      if (!isTrigger) {
        setMenuState(null);
      }
      if (overviewRef.current && !overviewRef.current.contains(target)) {
        setIsOverviewOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside, true);
    return () => document.removeEventListener('pointerdown', handleClickOutside, true);
  }, []);

  // Close floating menu on window resize or scroll
  useEffect(() => {
    const handleClose = () => {
      if (menuState) setMenuState(null);
    };
    window.addEventListener('resize', handleClose);
    window.addEventListener('scroll', handleClose, true);
    return () => {
      window.removeEventListener('resize', handleClose);
      window.removeEventListener('scroll', handleClose, true);
    };
  }, [menuState]);

  const handleScroll = (direction: number) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    // Accumulate quick clicks against the intended destination, not the animation's
    // intermediate position; each click advances by part of the current viewport.
    const step = el.clientWidth * TAB_SCROLL_CONFIG.buttonViewportFraction;
    const target = Math.max(0, Math.min(el.scrollWidth - el.clientWidth,
      (scrollTargetRef.current ?? el.scrollLeft) + direction * step));
    scrollTargetRef.current = target;
    el.scrollTo({ left: target, behavior: 'smooth' });
  };

  const handleStartRename = (board: BoardMetadata) => {
    if (board.isCensored && !isCensoredUnlocked) {
      return;
    }
    setEditingBoardId(board.id);
    setEditingName(board.name);
    setMenuState(null);
    setIsOverviewOpen(false);
  };

  const handleSaveRename = (boardId: string) => {
    if (editingName.trim()) {
      onRenameBoard(boardId, editingName.trim());
    }
    setEditingBoardId(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent, boardId: string) => {
    if (e.key === 'Enter') {
      handleSaveRename(boardId);
    } else if (e.key === 'Escape') {
      setEditingBoardId(null);
    }
  };

  const getNodeCountForBoard = (boardId: string) => {
    const defaultBoardId = boards[0]?.id || 'default';
    return allNodes.filter(n => (n.boardId || defaultBoardId) === boardId).length;
  };

  const filteredBoards = boards.filter(b =>
    b.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div
      className={`${
        embedded
          ? 'relative flex items-center min-w-0 w-full sm:w-auto max-w-full'
          : 'fixed bottom-[calc(0.75rem+var(--safe-area-bottom))] left-3 sm:bottom-6 sm:left-6 z-20 flex items-center min-w-0 max-w-[calc(100vw-360px)] max-sm:max-w-[calc(100vw-1.5rem)]'
      } select-none transition-opacity duration-200 ${
        disabled ? 'pointer-events-none opacity-40' : ''
      }`}
      onPointerDown={e => e.stopPropagation()}
    >
      <div className="flex items-center gap-1 sm:gap-1.5 p-1 sm:p-1.5 bg-gray-950/90 backdrop-blur-2xl border border-gray-800/90 rounded-2xl shadow-2xl relative min-w-0 w-full sm:w-auto max-w-full">
        {/* All Boards Overview Dropdown Trigger */}
        <div className="relative" ref={overviewRef}>
          <button
            onClick={() => setIsOverviewOpen(prev => !prev)}
            className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-all border shrink-0 ${
              isOverviewOpen
                ? 'bg-blue-600/20 text-blue-400 border-blue-500/50'
                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/60 border-transparent'
            }`}
            title={t('board.allBoards', locale)}
          >
            <LayoutGrid className="w-4 h-4 text-blue-400 shrink-0" />
            <span className="hidden sm:inline">{t('board.boards', locale)}</span>
            <span className="px-1.5 py-0.2 text-[10px] bg-gray-800 text-gray-400 rounded-full font-mono">
              {boards.length}
            </span>
          </button>

          {/* Overview List Modal / Dropdown */}
          {isOverviewOpen && (
            <div className="absolute bottom-full left-0 mb-3 w-[min(20rem,calc(100vw-1.5rem))] max-h-96 bg-gray-900/95 backdrop-blur-2xl border border-gray-700/80 rounded-2xl shadow-2xl p-2 z-50 flex flex-col animate-fadeIn">
              {/* Search & Header */}
              <div className="p-2 border-b border-gray-800 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-gray-200">
                    <ListFilter className="w-4 h-4 text-blue-400" />
                    <span>{t('board.allBoards', locale)} ({boards.length})</span>
                  </div>
                  <button
                    onClick={() => {
                      onAddBoard();
                      setIsOverviewOpen(false);
                    }}
                    className="flex items-center gap-1 px-2 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-medium transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('board.newBoard', locale)}</span>
                  </button>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder={t('board.searchPlaceholder', locale)}
                    className="w-full pl-8 pr-3 py-1.5 text-xs bg-gray-950/80 border border-gray-800 rounded-xl text-gray-200 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {/* Vertical Scrollable List */}
              <div className="overflow-y-auto max-h-60 p-1 space-y-1 mt-1 scrollbar-thin">
                {filteredBoards.length === 0 ? (
                  <div className="text-center py-6 text-xs text-gray-500">{t('board.noMatch', locale)}</div>
                ) : (
                  filteredBoards.map((b, idx) => {
                    const isActive = b.id === activeBoardId;
                    const count = getNodeCountForBoard(b.id);
                    return (
                      <div
                        key={b.id}
                        onClick={() => {
                          onSelectBoard(b.id);
                          setIsOverviewOpen(false);
                        }}
                        className={`flex items-center justify-between p-2 rounded-xl text-xs cursor-pointer transition-colors group ${
                          isActive
                            ? 'bg-blue-600/20 border border-blue-500/40 text-blue-300 font-semibold'
                            : 'hover:bg-gray-800 text-gray-300 hover:text-white border border-transparent'
                        }`}
                      >
                        <div className="flex items-center gap-2 truncate min-w-0">
                          <span className="text-[10px] text-gray-500 font-mono w-4">
                            {idx + 1}.
                          </span>
                          <span className="truncate">{b.name}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="px-2 py-0.5 rounded-full text-[10px] bg-gray-800/80 text-gray-400 font-mono">
                            {count} {t('board.objects', locale)}
                          </span>
                          <button
                            type="button"
                            data-board-menu-trigger="true"
                            onClick={e => {
                              e.stopPropagation();
                              handleOpenMenu(b, e.currentTarget);
                            }}
                            className={`p-1 text-gray-400 hover:text-white rounded-lg hover:bg-gray-700 transition-colors opacity-70 sm:opacity-0 sm:group-hover:opacity-100 ${
                              menuState?.board.id === b.id ? '!opacity-100 bg-gray-700 text-white' : ''
                            }`}
                            title={t('board.options', locale)}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        <div className="w-px h-5 bg-gray-800/80 mx-0.5 shrink-0" />

        {/* Scroll Left Button */}
        <button
          onClick={() => handleScroll(-1)}
          disabled={!canScrollLeft}
          className="p-0.5 sm:p-1 text-gray-400 hover:text-white hover:bg-gray-800 rounded-lg transition-colors shrink-0 disabled:opacity-30 disabled:pointer-events-none"
          title={t('board.scrollLeft', locale)}
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        {/* Horizontal Scrollable Tabs */}
        <div
          ref={scrollContainerRef}
          onScroll={updateScrollBounds}
          className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain scrollbar-none py-0.5 px-0.5"
        >
          <div ref={tabsContentRef} className="flex items-center gap-1 min-w-max">
          {boards.map((board) => {
            const isActive = board.id === activeBoardId;
            const isEditing = board.id === editingBoardId;
            const nodeCount = getNodeCountForBoard(board.id);

            return (
              <div
                key={board.id}
                data-board-tab-id={board.id}
                className="relative group shrink-0"
                onContextMenu={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleOpenMenu(board, e.currentTarget);
                }}
              >
                {isEditing ? (
                  <div className="flex items-center gap-1 px-2 py-1 bg-gray-800 rounded-xl border border-blue-500 shadow-inner">
                    <input
                      ref={editInputRef}
                      type="text"
                      value={editingName}
                      onChange={e => setEditingName(e.target.value)}
                      onKeyDown={e => handleKeyDown(e, board.id)}
                      onBlur={() => handleSaveRename(board.id)}
                      className="bg-transparent text-xs text-white font-medium focus:outline-none w-24 px-1"
                    />
                    <button
                      onClick={() => handleSaveRename(board.id)}
                      className="p-0.5 text-emerald-400 hover:text-emerald-300"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setEditingBoardId(null)}
                      className="p-0.5 text-gray-400 hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div
                    onClick={() => onSelectBoard(board.id)}
                    onDoubleClick={() => handleStartRename(board)}
                    className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 rounded-xl text-xs font-medium transition-all cursor-pointer select-none ${
                      isActive
                        ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-600/30 font-semibold'
                        : 'text-gray-300 hover:text-white hover:bg-gray-850 bg-gray-900/60 border border-gray-800/80'
                    }`}
                    title={board.name}
                  >
                    {board.isCensored && (
                      <span
                        className="shrink-0"
                        title={
                          isCensoredUnlocked
                            ? t('board.lockUnlocked', locale)
                            : t('board.lockLocked', locale)
                        }
                      >
                        <Lock
                          className={`w-3 h-3 ${
                            isCensoredUnlocked ? 'text-emerald-300' : 'text-amber-400'
                          }`}
                        />
                      </span>
                    )}

                    <span className="max-w-[76px] sm:max-w-[120px] truncate">{board.name}</span>

                    {/* Node count pill */}
                    <span
                      className={`px-1.5 py-0.2 text-[10px] rounded-full font-mono font-medium ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-gray-800 text-gray-400'
                      }`}
                    >
                      {nodeCount}
                    </span>

                    {/* Options Hamburger Menu Trigger */}
                    <button
                      type="button"
                      data-board-menu-trigger="true"
                      onClick={e => {
                        e.stopPropagation();
                        handleOpenMenu(board, e.currentTarget);
                      }}
                      className={`p-0.5 sm:p-1 rounded-lg hover:bg-white/25 text-gray-300 hover:text-white transition-all cursor-pointer ${
                        isActive ? 'opacity-85 hover:opacity-100' : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100'
                      } ${menuState?.board.id === board.id ? '!opacity-100 bg-white/25 text-white' : ''}`}
                      title={t('board.options', locale)}
                      aria-label={t('board.options', locale)}
                    >
                      <MoreVertical className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          </div>
        </div>

        {/* Scroll Right Button */}
        <button
          onClick={() => handleScroll(1)}
          disabled={!canScrollRight}
          className="p-0.5 sm:p-1 text-gray-400 hover:text-white hover:bg-gray-800 rounded-lg transition-colors shrink-0 disabled:opacity-30 disabled:pointer-events-none"
          title={t('board.scrollRight', locale)}
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        {/* Add New Board Button */}
        <button
          onClick={() => onAddBoard()}
          className="flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-xl text-xs font-medium text-blue-400 hover:text-blue-300 hover:bg-blue-600/10 border border-dashed border-blue-500/40 hover:border-blue-400 transition-all shrink-0 ml-0.5 sm:ml-1"
          title={t('board.newBoardTip', locale)}
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{t('board.newBoard', locale)}</span>
        </button>

        {/* Censored Status & Quick Lock/Unlock Shortcut Button */}
        {boards.some(b => b.isCensored) && onToggleLockSession && (
          <button
            onClick={onToggleLockSession}
            className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl text-xs font-medium transition-all shrink-0 ml-0.5 sm:ml-1 border shadow-sm ${
              isCensoredUnlocked
                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/25 hover:border-emerald-400'
                : 'bg-amber-500/15 text-amber-400 border-amber-500/40 hover:bg-amber-500/25 hover:border-amber-400 animate-pulse'
            }`}
            title={`Alt + L (${isCensoredUnlocked ? t('board.lockUnlocked', locale) : t('board.lockLocked', locale)})`}
          >
            {isCensoredUnlocked ? (
              <Unlock className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Lock className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span className="hidden sm:inline">
              {isCensoredUnlocked ? t('board.lockUnlocked', locale) : t('board.lockLocked', locale)}
            </span>
            <span className="hidden sm:inline text-[10px] font-mono text-gray-400/90 ml-0.5 px-1 py-0.2 bg-black/40 rounded border border-white/10">
              Alt+L
            </span>
          </button>
        )}
      </div>

      {/* Portal-rendered Dropdown Menu (Guarantees zero clipping from overflow-x-auto or z-index) */}
      {menuState &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              bottom: `${menuState.bottom}px`,
              left: `${menuState.left}px`,
              zIndex: 99999,
            }}
            className="w-48 bg-gray-900/98 backdrop-blur-2xl border border-gray-700/90 rounded-2xl shadow-2xl p-1.5 animate-fadeIn select-none shadow-black/80 ring-1 ring-white/10"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => e.stopPropagation()}
          >
            {/* Header / Board Name indicator */}
            <div className="px-2.5 py-1.5 mb-1 border-b border-gray-800 text-[11px] font-semibold text-gray-400 flex items-center justify-between">
              <span className="truncate max-w-[120px] text-gray-200 font-medium">
                {menuState.board.name}
              </span>
              <span className="text-[10px] font-mono text-gray-500">
                {getNodeCountForBoard(menuState.board.id)} {t('board.objects', locale)}
              </span>
            </div>

            {menuState.board.isCensored && !isCensoredUnlocked ? (
              <div className="px-2.5 py-2.5 text-center text-xs text-amber-300 bg-amber-500/10 rounded-xl border border-amber-500/20 my-1">
                <div className="flex items-center justify-center gap-1.5 font-semibold">
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                  <span>{t('board.lockedState', locale)}</span>
                </div>
                <div className="text-[10px] text-gray-400 mt-1 leading-relaxed">
                  {t('board.lockedDesc', locale)}
                </div>
              </div>
            ) : (
              <>
                {/* 重新命名 */}
                <button
                  type="button"
                  onClick={() => {
                    const target = menuState.board;
                    setMenuState(null);
                    handleStartRename(target);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 text-xs text-gray-300 hover:text-white hover:bg-gray-800/80 rounded-xl text-left transition-colors cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5 text-blue-400" />
                  <span>{t('board.rename', locale)}</span>
                </button>

                {/* 設為機敏保護 (需密碼) / 解除機敏保護 */}
                {onToggleCensoredBoard && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetBoardId = menuState.board.id;
                      setMenuState(null);
                      onToggleCensoredBoard(targetBoardId);
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-2 text-xs rounded-xl text-left transition-colors cursor-pointer ${
                      menuState.board.isCensored
                        ? 'text-amber-300 hover:text-white hover:bg-amber-950/40'
                        : 'text-gray-300 hover:text-white hover:bg-gray-800/80'
                    }`}
                  >
                    {menuState.board.isCensored ? (
                      <>
                        <Unlock className="w-3.5 h-3.5 text-amber-400" />
                        <span>{t('board.unprotect', locale)}</span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5 text-blue-400" />
                        <span>{t('board.protect', locale)}</span>
                      </>
                    )}
                  </button>
                )}

                {/* 刪除畫布 */}
                {boards.length > 1 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const targetBoardId = menuState.board.id;
                      const targetBoardName = menuState.board.name;
                      setMenuState(null);
                      const choice = await confirm({
                        title: t('board.delete', locale),
                        message: t('board.deleteConfirm', locale).replace('{name}', targetBoardName),
                        confirmLabel: t('board.delete', locale),
                        destructive: true,
                      });
                      if (choice) onDeleteBoard(targetBoardId);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 text-xs text-red-400 hover:text-red-300 hover:bg-red-950/50 rounded-xl text-left transition-colors cursor-pointer border-t border-gray-800/80 mt-1 pt-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('board.delete', locale)}</span>
                  </button>
                )}
              </>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};

export default BoardTabs;
