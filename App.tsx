import React, { useState, useRef, useEffect, useCallback, useMemo, Suspense } from 'react';
import type {
  CanvasNode,
  ImageNode,
  VideoNode,
  TextNode,
  SourceDetail,
  BoardMetadata,
  ProjectMetadata,
  GoogleUserProfile,
  SyncStatus,
  ViewportState,
  ClipboardPayload,
} from './types';
import {
  blobToBase64,
  downloadSingleNode,
  batchDownloadNodes,
  exportBoardToPng,
} from './utils/canvasUtils';
import { generateFromNodes } from './services/geminiService';
import { saveGeneratedImage } from './services/generatedImageService';
import { appendImageVariant, applyImageVariant, getImageVariants, selectImageVariant, removeImageVariant, expandImageVariantNodes, mergeSyncedImageAssets } from './utils/imageVariants';
import { getGenerationSources } from './utils/generationSources';
import { getImage, storeImage, isDriveFileId } from './services/dbService';
import {
  subscribeAuth,
  getCurrentUser,
  getAccessToken,
  getValidAccessToken,
  refreshGoogleToken,
  tryFetchLocalGcloudToken,
  isLocalEnvironment,
  handleOAuthCallback,
  isAuthPopupInProgress,
  signInWithGooglePopup,
  initiateOAuthImplicit,
  initiateOAuthPKCE,
  ensureGISLoaded,
  checkAuthRefreshWorkerReady,
  isAuthRefreshWorkerReadyCached,
  hasStoredRefreshToken,
} from './services/googleAuthService';
import {
  listProjects,
  createProject,
  renameProject,
  deleteProject,
  uploadAssetToDrive,
  deleteAssetFromDrive,
  ensureAssetsFolder,
  getFileParentFolderId,
  syncUnuploadedImageNodes,
  healProjectImageNodes,
  getFileModifiedTime,
} from './services/googleDriveService';
import { fetchImageBlob } from './services/atlasCloudService';
import {
  saveGraphToSheet,
  loadGraphFromSheet,
  saveProjectPasswordToSheet,
  removeNodesFromProjectSpreadsheet,
  isSheetsRateLimited,
  getSheetsRateLimitRemainingSeconds,
} from './services/googleSheetsService';
import {
  DEFAULT_MODEL_ID,
  DEFAULT_MODALITY_MODELS,
  getModelById,
  migrateOldModelId,
} from './services/modelsConfig';
import { getLocale, toggleLocale, subscribeLocale, Locale, t } from './services/i18n';
import type { ModalityType } from './types';

/** Outcome of the orphan-asset dialog: keep files in Drive, trash them, or abort the whole delete. */
type OrphanAssetChoice = 'keep' | 'trash' | null;

import NodeRenderer, { nodeObjectUrlCache } from './components/NodeRenderer';
import { AssetDeletionDialog } from './components/AssetDeletionDialog';
import { getVariantOrphanFiles, trashVariantFiles } from './services/variantDeletionService';
import { ConfirmDialog, useConfirm } from './components/ui/ConfirmDialog';
import { isAnyModalOpen as isAnySharedModalOpen } from './components/ui/Modal';
import TopNavigation from './components/TopNavigation';
import CanvasOverlayStack from './components/CanvasOverlayStack';
import CanvasNotices, { type ToastTone } from './components/CanvasNotices';
import BoardTabs from './components/BoardTabs';
import { CensoredUnlockModal, CensoredLockedIndicator, PasswordManageModal } from './components/CensoredOverlay';
import { NodeInfoModal } from './components/NodeInfoModal';
import {
  getModelParams,
  saveModelParams,
  getInspectorOpenState,
  setInspectorOpenState,
  countModifiedParams,
  getModelModality,
  findClosestAspectRatio,
} from './services/modelParamsService';
import UnifiedSubToolbar from './components/UnifiedSubToolbar';
import { Minimap } from './components/Minimap';
import { filterVisibleCanvasNodes } from './utils/viewportCulling';
import {
  checkForAppUpdate,
  hasAttemptedAutoReload,
  performManualAppUpdate,
  performSafeAutoReload,
} from './services/versionCheckService';

const ModelSelectorModal = React.lazy(() => import('./components/ModelSelectorModal'));
const ProjectModal = React.lazy(() => import('./components/ProjectModal'));
const AuthSettingsModal = React.lazy(() => import('./components/AuthSettingsModal'));
const ProtectedAssetRescueModal = React.lazy(() => import('./components/ProtectedAssetRescueModal'));
const InspectorPanel = React.lazy(() =>
  import('./components/InspectorPanel').then(m => ({ default: m.InspectorPanel }))
);
const ContextMenu = React.lazy(() => import('./components/ContextMenu'));
const MediaViewerModal = React.lazy(() => import('./components/MediaViewerModal'));
import {
  getDefaultNodeSize,
  setDefaultNodeSize,
  resetNodesAspectRatio,
  applyOptimalSizeToNodes,
  autoArrangeNodes,
  alignNodes,
  distributeNodes,
  AlignType,
  DistributeType,
  fitDimensions,
} from './services/nodeSizingService';
import {
  copyNodesToClipboard,
  getInternalClipboardPayload,
  clearInternalCutState,
  isInternalNodeClipboardText,
} from './services/clipboardService';
import {
  RescuableAsset,
  scanForLostAssets,
  restoreAssetsToCanvas,
  discardRescuableAssets,
} from './services/assetRescueService';
import {
  Sparkles,
  Loader2,
  UploadCloud,
  Trash2,
  Folder,
  AlertCircle,
  RotateCw,
  LogIn,
  ExternalLink,
  X,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

const checkOverlap = (
  rect1: { x: number; y: number; width: number; height: number },
  rect2: { x: number; y: number; width: number; height: number }
) => {
  const padding = 20;
  return (
    rect1.x < rect2.x + rect2.width + padding &&
    rect1.x + rect1.width + padding > rect2.x &&
    rect1.y < rect2.y + rect2.height + padding &&
    rect1.y + rect1.height + padding > rect2.y
  );
};

const findOpenPosition = (
  startX: number,
  startY: number,
  width: number,
  height: number,
  nodes: CanvasNode[]
): { x: number; y: number } => {
  let x = startX;
  let y = startY;
  let attempt = 0;
  const maxAttempts = 100;
  let radius = 150;
  const radiusIncrement = 50;
  let angle = Math.random() * 2 * Math.PI;
  const angleIncrement = Math.PI / 8;

  while (attempt < maxAttempts) {
    let hasCollision = false;
    const newNodeRect = { x, y, width, height };
    for (const node of nodes) {
      const existingNodeRect = { x: node.x, y: node.y, width: node.width, height: node.height };
      if (checkOverlap(newNodeRect, existingNodeRect)) {
        hasCollision = true;
        break;
      }
    }

    if (!hasCollision) {
      return { x, y };
    }

    angle += angleIncrement;
    if (angle > Math.PI * 2) {
      angle -= Math.PI * 2;
      radius += radiusIncrement;
    }
    x = startX + radius * Math.cos(angle);
    y = startY + radius * Math.sin(angle);
    attempt++;
  }

  return { x: startX, y: startY + height + 50 };
};

const DEFAULT_BOARD_ID = 'board_main';

const TOAST_CONFIG = {
  durationMs: 2200,
} as const;

const App: React.FC = () => {
  // Auth state
  const [user, setUser] = useState<GoogleUserProfile | null>(getCurrentUser());

  // Projects state
  const [projects, setProjects] = useState<ProjectMetadata[]>([]);
  const [currentProject, setCurrentProject] = useState<ProjectMetadata | null>(() => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const urlProjectId = urlParams.get('project');

      const u = getCurrentUser();
      const email = u?.email;
      const raw = email ? localStorage.getItem(`ai_mix_board_last_project_meta_${email}`) : null;
      const fallback = localStorage.getItem('ai_mix_board_last_project_meta');
      const item = raw || fallback;
      const parsed = item ? JSON.parse(item) : null;

      if (urlProjectId) {
        if (parsed && parsed.id === urlProjectId) {
          return parsed;
        }
        return {
          id: urlProjectId,
          name: '載入中...',
          folderId: urlProjectId,
          spreadsheetId: '',
        };
      }
      return parsed;
    } catch {
      return null;
    }
  });
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [isLoadingProjectData, setIsLoadingProjectData] = useState(false);
  const [projectDataError, setProjectDataError] = useState<string | null>(null);
  const [retryProjectLoadTrigger, setRetryProjectLoadTrigger] = useState(0);

  const isProjectBusy = isLoadingProjectData || (isLoadingProjects && !currentProject);

  // Multi-Board state
  const [boards, setBoards] = useState<BoardMetadata[]>([
    { id: DEFAULT_BOARD_ID, name: 'MAIN', createdAt: new Date().toISOString() },
  ]);
  const [activeBoardId, setActiveBoardId] = useState<string>(() => {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const urlBoardId = urlParams.get('board');
      if (urlBoardId) return urlBoardId;
    } catch {}
    return DEFAULT_BOARD_ID;
  });
  const [allNodes, setAllNodes] = useState<CanvasNode[]>([]);
  const [viewports, setViewports] = useState<Record<string, ViewportState>>({});
  const [selectedModels, setSelectedModels] = useState<Record<string, string>>({});

  // Active Canvas View & Selection
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
  const [view, setView] = useState<ViewportState>({ x: 0, y: 0, zoom: 1 });
  const [selectedModelId, setSelectedModelId] = useState<string>(DEFAULT_MODEL_ID);
  const [modelParams, setModelParams] = useState<Record<string, any>>(() => getModelParams(DEFAULT_MODEL_ID));
  const modelParamsRef = useRef<Record<string, any>>(modelParams);
  modelParamsRef.current = modelParams;
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(() => getInspectorOpenState());
  const [mediaViewerTargetId, setMediaViewerTargetId] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    setModelParams(getModelParams(selectedModelId));
  }, [selectedModelId]);

  const handleToggleInspector = useCallback(() => {
    setIsInspectorOpen(prev => {
      const next = !prev;
      setInspectorOpenState(next);
      return next;
    });
  }, []);

  // Localization State
  const [locale, setLocaleState] = useState<Locale>(() => getLocale());
  useEffect(() => {
    return subscribeLocale(newLocale => setLocaleState(newLocale));
  }, []);

  // Multi-Modality State & Switching
  const currentModel = useMemo(() => {
    return getModelById(selectedModelId);
  }, [selectedModelId]);

  const activeModality = useMemo<ModalityType>(() => {
    return getModelModality(currentModel);
  }, [currentModel]);

  const handleSelectModality = useCallback((modality: 'text' | 'image' | 'video' | 'audio') => {
    const targetModelId = DEFAULT_MODALITY_MODELS[modality];
    if (targetModelId) {
      setSelectedModelId(targetModelId);
      localStorage.setItem('ai_mix_board_last_model', targetModelId);
      const params = getModelParams(targetModelId, getModelById(targetModelId));
      setModelParams(params);
    }
  }, []);

  // Drag-and-drop file upload onto canvas state
  const [isDraggingFileOver, setIsDraggingFileOver] = useState(false);

  // Marquee Box Selection state
  const [marqueeBox, setMarqueeBox] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const isSpacePressedRef = useRef(false);
  isSpacePressedRef.current = isSpacePressed;

  // Manage body classes for instant global cursor and user-select behavior
  useEffect(() => {
    if (isSpacePressed) {
      document.body.classList.add('space-pan-active');
    } else {
      document.body.classList.remove('space-pan-active');
      document.body.classList.remove('space-pan-dragging');
    }
  }, [isSpacePressed]);

  useEffect(() => {
    if (isPanning) {
      document.body.classList.add('space-pan-dragging');
    } else {
      document.body.classList.remove('space-pan-dragging');
    }
  }, [isPanning]);

  useEffect(() => {
    return () => {
      document.body.classList.remove('space-pan-active');
      document.body.classList.remove('space-pan-dragging');
    };
  }, []);

  // Orphan-asset step of node deletion: null when idle. `deletingIndex` is null while
  // waiting for a choice and the current file index while trashing in Drive.
  const [orphanAssetModal, setOrphanAssetModal] = useState<{
    orphanFiles: { fileId: string; fileName: string }[];
    deletingIndex: number | null;
    onChoose: (choice: OrphanAssetChoice) => void;
  } | null>(null);
  const confirm = useConfirm();
  const [deletingNodeIds, setDeletingNodeIds] = useState<Set<string>>(new Set());

  // Sync & Generation state
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('offline');
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [activeJobCount, setActiveJobCount] = useState(0);
  const isGenerating = activeJobCount > 0;
  const [error, setError] = useState<string | null>(null);
  const [copiedNodesClipboard, setCopiedNodesClipboard] = useState<CanvasNode[]>([]);
  const [cutNodeIds, setCutNodeIds] = useState<Set<string>>(new Set());
  const [clipboardMeta, setClipboardMeta] = useState<ClipboardPayload | null>(() => getInternalClipboardPayload());
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, tone: ToastTone = 'info') => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ message, tone });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, TOAST_CONFIG.durationMs);
  }, []);

  // Modals state
  const [isModelModalOpen, setIsModelModalOpen] = useState(false);
  const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isRescueModalOpen, setIsRescueModalOpen] = useState(false);
  const [infoModalNode, setInfoModalNode] = useState<CanvasNode | null>(null);
  const variantGenerationJobs = useRef(new Set<string>());
  const [isScanningRescue, setIsScanningRescue] = useState(false);
  const [rescuableAssets, setRescuableAssets] = useState<RescuableAsset[]>([]);
  const [isRescueBannerDismissed, setIsRescueBannerDismissed] = useState(false);
  const [isSyncingAssets, setIsSyncingAssets] = useState(false);
  const unuploadedAssetCount = useMemo(() => {
    if (isLoadingProjectData) return 0;
    return expandImageVariantNodes(allNodes).filter(
      n =>
        (n.type === 'image' || n.type === 'video') &&
        n.status !== 'generating' &&
        n.status !== 'error' &&
        (!n.driveFileId || !isDriveFileId(n.driveFileId))
    ).length;
  }, [allNodes, isLoadingProjectData]);

  // Context Menu State
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    position: { x: number; y: number };
    targetType: 'node' | 'canvas';
    targetId?: string;
  }>({
    isOpen: false,
    position: { x: 0, y: 0 },
    targetType: 'canvas',
  });

  const canvasRef = useRef<HTMLDivElement>(null);
  const [touchCanvasMode, setTouchCanvasMode] = useState<'pan' | 'select'>('pan');
  const touchCanvasModeRef = useRef<'pan' | 'select'>(touchCanvasMode);
  touchCanvasModeRef.current = touchCanvasMode;
  const activeTouchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const canvasLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const clearCanvasLongPress = useCallback(() => {
    if (canvasLongPressTimerRef.current) {
      clearTimeout(canvasLongPressTimerRef.current);
      canvasLongPressTimerRef.current = null;
    }
    canvasLongPressOriginRef.current = null;
  }, []);
  const dragInfoRef = useRef<{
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
  } | null>(null);

  const saveTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isInitialLoadRef = useRef<boolean>(true);
  const loadedProjectIdRef = useRef<string | null>(null);

  // Undo / Redo History Stack (up to 50 steps)
  const undoStackRef = useRef<CanvasNode[][]>([]);
  const redoStackRef = useRef<CanvasNode[][]>([]);
  const isPerformingHistoryActionRef = useRef<boolean>(false);
  const [historyCounts, setHistoryCounts] = useState<{ undo: number; redo: number }>({ undo: 0, redo: 0 });

  // Filter nodes for the current active board
  const currentBoardId = activeBoardId || boards[0]?.id || DEFAULT_BOARD_ID;
  const currentBoard = useMemo(() => {
    return boards.find(b => b.id === currentBoardId) || boards[0];
  }, [boards, currentBoardId]);
  const isCurrentBoardCensored = Boolean(currentBoard?.isCensored);
  const isCurrentBoardCensoredRef = useRef<boolean>(isCurrentBoardCensored);
  isCurrentBoardCensoredRef.current = isCurrentBoardCensored;

  // Censored Canvas & Sensitive Protection State
  const [projectPassword, setProjectPassword] = useState<string>('');
  const projectPasswordRef = useRef<string>('');
  projectPasswordRef.current = projectPassword;
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [isUnlockModalOpen, setIsUnlockModalOpen] = useState(false);
  const [isCensoredUnlocked, setIsCensoredUnlocked] = useState<boolean>(false);
  const isCensoredUnlockedRef = useRef<boolean>(isCensoredUnlocked);
  const censoredLockVersionRef = useRef(0);
  isCensoredUnlockedRef.current = isCensoredUnlocked;
  const isCurrentBoardLocked = isCurrentBoardCensored && !isCensoredUnlocked;
  const isCurrentBoardLockedRef = useRef(isCurrentBoardLocked);
  isCurrentBoardLockedRef.current = isCurrentBoardLocked;
  // Rescue lists are project-wide and can include protected boards' assets even on a safe tab.
  const isRescueLocked = boards.some(board => board.isCensored) && !isCensoredUnlocked;
  const isRescueLockedRef = useRef(isRescueLocked);
  isRescueLockedRef.current = isRescueLocked;

  // Ensure no nodes remain selected when the canvas enters locked read-only state
  useEffect(() => {
    if (isCurrentBoardLocked) {
      setSelectedNodeIds(new Set());
    }
  }, [isCurrentBoardLocked]);

  const currentBoardNodes = useMemo(() => {
    const filtered = allNodes.filter(n => (n.boardId || boards[0]?.id || DEFAULT_BOARD_ID) === currentBoardId);
    // Fallback: If filtered is empty, but allNodes has nodes and there is only 1 board,
    // show all nodes so nodes are NEVER hidden due to a boardId mismatch!
    if (filtered.length === 0 && allNodes.length > 0 && boards.length <= 1) {
      return allNodes;
    }
    return filtered;
  }, [allNodes, boards, currentBoardId]);

  // Performance & State synchronization refs
  const allNodesRef = useRef(allNodes);
  allNodesRef.current = allNodes;
  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const viewportsRef = useRef(viewports);
  viewportsRef.current = viewports;
  const selectedModelsRef = useRef(selectedModels);
  selectedModelsRef.current = selectedModels;
  const currentBoardIdRef = useRef(currentBoardId);
  currentBoardIdRef.current = currentBoardId;
  const viewRef = useRef(view);
  viewRef.current = view;
  const selectedModelIdRef = useRef(selectedModelId);
  selectedModelIdRef.current = selectedModelId;
  const selectedNodeIdsRef = useRef(selectedNodeIds);
  selectedNodeIdsRef.current = selectedNodeIds;
  const isProjectBusyRef = useRef(isProjectBusy);
  isProjectBusyRef.current = isProjectBusy;
  const currentProjectRef = useRef(currentProject);
  currentProjectRef.current = currentProject;

  // 1. Listen for Google Auth changes, handle OAuth redirect callback, and maintain active login state
  useEffect(() => {
    const unsubscribe = subscribeAuth(newUser => {
      setUser(newUser);
    });

    // Handle OAuth redirect callback (PKCE code or implicit hash token)
    handleOAuthCallback().then(res => {
      if (res.success && res.profile) {
        setUser(res.profile);
      }
    }).catch(err => console.warn('OAuth callback error', err));

    // Proactively verify or refresh on window focus and visibility change (throttled & non-intrusive)
    let lastFocusCheck = 0;
    const checkAndMaintainAuth = () => {
      if (isAuthPopupInProgress()) return;

      const now = Date.now();
      if (now - lastFocusCheck < 10000) return; // At most once every 10 seconds
      lastFocusCheck = now;

      const u = getCurrentUser();
      if (u) {
        // Only trigger proactive refresh if NOT already expired, but expiring soon (< 3 min)
        if (!u.isExpired && u.expiresAt > now && u.expiresAt <= now + 180000) {
          refreshGoogleToken().catch(() => {});
        }
      } else if (isLocalEnvironment()) {
        tryFetchLocalGcloudToken().catch(() => {});
      }
    };

    window.addEventListener('focus', checkAndMaintainAuth);
    document.addEventListener('visibilitychange', checkAndMaintainAuth);

    // Initial check
    checkAndMaintainAuth();

    // In local environment, poll every 5 seconds if not authenticated yet to auto-detect gcloud
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    if (isLocalEnvironment()) {
      pollTimer = setInterval(() => {
        if (!getCurrentUser() && !isAuthPopupInProgress()) {
          tryFetchLocalGcloudToken().catch(() => {});
        }
      }, 5000);
    }

    return () => {
      unsubscribe();
      window.removeEventListener('focus', checkAndMaintainAuth);
      document.removeEventListener('visibilitychange', checkAndMaintainAuth);
      if (pollTimer) clearInterval(pollTimer);
    };
  }, []);

  // 2. Load Google Drive Projects
  const loadProjects = useCallback(async () => {
    const token = getAccessToken();
    if (!token) {
      setSyncStatus('offline');
      return;
    }

    setIsLoadingProjects(true);
    setError(null);

    try {
      const list = await listProjects(token);
      setProjects(list);
      if (list.length > 0) {
        let savedProjectId: string | null = null;
        try {
          const email = getCurrentUser()?.email;
          if (email) {
            savedProjectId = localStorage.getItem(`ai_mix_board_last_project_${email}`);
          }
          if (!savedProjectId) {
            savedProjectId = localStorage.getItem('ai_mix_board_last_project');
          }
        } catch (e) {
          console.warn('Failed to read last project from localStorage:', e);
        }

        const urlParams = new URLSearchParams(window.location.search);
        const urlProjectId = urlParams.get('project');

        const matchedByUrl = urlProjectId ? list.find(p => p.id === urlProjectId) : null;
        const matchedProject = savedProjectId ? list.find(p => p.id === savedProjectId) : null;

        setCurrentProject(prev => {
          if (urlProjectId && matchedByUrl) {
            return matchedByUrl;
          }
          if (prev && list.some(p => p.id === prev.id)) {
            const fresh = list.find(p => p.id === prev.id);
            return fresh || prev;
          }
          return matchedProject || list[0];
        });
      } else {
        const defaultProject = await createProject(token, '預設畫布專案');
        setProjects([defaultProject]);
        setCurrentProject(defaultProject);
      }
    } catch (err: any) {
      console.error('Failed to list Google Drive projects:', err);
      const msg = String(err?.message || '');
      const isAuthErr = /401|UNAUTHENTICATED|invalid authentication credentials|Invalid Credentials|OAuth 2/i.test(msg);
      const isScopeError = msg.includes('insufficient') || msg.includes('scopes') || msg.includes('PERMISSION_DENIED');
      if (isAuthErr) {
        setProjectDataError('AUTH_EXPIRED');
      } else if (isScopeError) {
        setError('Google Drive 權限不足，請重新授權。');
      } else {
        setError('載入專案列表失敗，請稍後重試。');
      }
      setSyncStatus('error');
    } finally {
      setIsLoadingProjects(false);
    }
  }, []);

  const userEmail = user?.email;
  const userToken = user?.isExpired ? null : user?.accessToken;

  useEffect(() => {
    if (userEmail && userToken) {
      loadProjects();
    } else if (!userEmail) {
      setProjects([]);
      setCurrentProject(null);
      setSyncStatus('offline');
    }
  }, [userEmail, userToken, loadProjects, retryProjectLoadTrigger]);

  // Persist the active project (per account and globally) so the next launch restores it.
  // Every handler that changes currentProject relies on this instead of writing localStorage itself.
  useEffect(() => {
    if (!currentProject) return;
    try {
      const email = user?.email || getCurrentUser()?.email;
      if (email) {
        localStorage.setItem(`ai_mix_board_last_project_${email}`, currentProject.id);
        localStorage.setItem(`ai_mix_board_last_project_meta_${email}`, JSON.stringify(currentProject));
      }
      localStorage.setItem('ai_mix_board_last_project', currentProject.id);
      localStorage.setItem('ai_mix_board_last_project_meta', JSON.stringify(currentProject));
    } catch (e) {
      console.warn('Failed to persist last project to localStorage:', e);
    }
  }, [currentProject, user?.email]);

  // Keep URL query parameters (?project=...&board=...) synchronized with active project and board
  useEffect(() => {
    if (!currentProject?.id) return;
    const url = new URL(window.location.href);
    let changed = false;

    if (url.searchParams.get('project') !== currentProject.id) {
      url.searchParams.set('project', currentProject.id);
      changed = true;
    }
    if (currentBoardId && url.searchParams.get('board') !== currentBoardId) {
      url.searchParams.set('board', currentBoardId);
      changed = true;
    }
    if (changed) {
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  }, [currentProject?.id, currentBoardId]);

  // Handle browser Back / Forward buttons
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const pId = params.get('project');
      const bId = params.get('board');

      if (pId && pId !== currentProjectRef.current?.id) {
        const found = projects.find(p => p.id === pId);
        if (found) {
          setCurrentProject(found);
        }
      }
      if (bId && bId !== currentBoardIdRef.current) {
        setActiveBoardId(bId);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [projects]);

  // 3. Load multi-board graph data from Google Sheet when current project changes
  useEffect(() => {
    if (!currentProject || !currentProject.spreadsheetId) return;

    const curUser = getCurrentUser();
    const token = getAccessToken();
    if (!token) return;
    if (curUser?.isExpired) {
      setProjectDataError('AUTH_EXPIRED');
      setIsLoadingProjectData(false);
      return;
    }

    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }

    let isMounted = true;
    isInitialLoadRef.current = true;
    loadedProjectIdRef.current = null;
    lastKnownSheetModifiedTimeRef.current = null;
    setIsLoadingProjectData(true);
    setProjectDataError(null);
    setSyncStatus('loading');

    loadGraphFromSheet(token, currentProject.spreadsheetId)
      .then(loadedData => {
        if (!isMounted) return;

        const loadedBoards = loadedData.boards.length > 0
          ? loadedData.boards
          : [{ id: DEFAULT_BOARD_ID, name: 'MAIN', createdAt: new Date().toISOString() }];

        const urlParams = new URLSearchParams(window.location.search);
        const urlBoardId = urlParams.get('board');

        let savedBoardId: string | null = null;
        try {
          savedBoardId = localStorage.getItem(`ai_mix_board_last_board_${currentProject.id}`);
        } catch {}

        const initialBoardId =
          (urlBoardId && loadedBoards.some(b => b.id === urlBoardId))
            ? urlBoardId
            : ((savedBoardId && loadedBoards.some(b => b.id === savedBoardId))
                ? savedBoardId
                : loadedBoards[0].id);

        setBoards(loadedBoards);
        const pass = loadedData.projectPassword || '';
        setProjectPassword(pass);
        projectPasswordRef.current = pass;
        // Unlocking is valid only while this window retains focus; never restore it from storage.
        setIsCensoredUnlocked(false);
        setActiveBoardId(initialBoardId);
        setAllNodes(loadedData.nodes);
        undoStackRef.current = [];
        redoStackRef.current = [];
        setHistoryCounts({ undo: 0, redo: 0 });
        setViewports(loadedData.viewports);
        const migratedModels: Record<string, string> = {};
        Object.entries(loadedData.selectedModels || {}).forEach(([bId, mId]) => {
          migratedModels[bId] = migrateOldModelId(mId);
        });
        setSelectedModels(migratedModels);
        setSelectedNodeIds(new Set());

        // Restore cut ghosting only if cut originated from this project
        const curPayload = getInternalClipboardPayload();
        if (curPayload && curPayload.isCut && curPayload.sourceProjectId === currentProject.id) {
          setCutNodeIds(new Set(curPayload.sourceNodeIds || []));
        } else {
          setCutNodeIds(new Set());
        }

        const initialView = loadedData.viewports[initialBoardId] || { x: 0, y: 0, zoom: 1 };
        setView(initialView);

        const initialModel = migratedModels[initialBoardId] || DEFAULT_MODEL_ID;
        setSelectedModelId(initialModel);

        setSyncStatus('saved');
        setLastSavedAt(new Date());
        loadedProjectIdRef.current = currentProject.id;
        setIsLoadingProjectData(false);

        // Record the Sheet's Drive modifiedTime so we can detect updates from other devices
        void getFileModifiedTime(token, currentProject.spreadsheetId).then(modTime => {
          if (isMounted && modTime && currentProjectRef.current?.id === currentProject.id) {
            lastKnownSheetModifiedTimeRef.current = modTime;
          }
        });

        setTimeout(() => {
          if (isMounted) {
            isInitialLoadRef.current = false;
          }
        }, 300);

        // Non-destructively auto-heal any unlinked image nodes from Drive
        healProjectImageNodes(
          token,
          currentProject.folderId,
          currentProject.spreadsheetId,
          currentProject.assetsFolderId,
          loadedData.nodes
        ).then(({ healedNodes, healedCount }) => {
          if (isMounted && healedCount > 0) {
            setAllNodes(healedNodes);
            allNodesRef.current = healedNodes;
          }
        }).catch(err => console.warn('Auto-healing nodes non-destructively failed:', err));
      })
      .catch(err => {
        if (!isMounted) return;
        console.error('Failed to load graph from Google Sheet:', err);
        setProjectDataError(err.message || '載入專案資料失敗');
        setSyncStatus('error');
        setIsLoadingProjectData(false);
        isInitialLoadRef.current = false;
      });

    return () => {
      isMounted = false;
    };
  }, [currentProject?.id, currentProject?.spreadsheetId, user?.accessToken, retryProjectLoadTrigger]);

  const handleRetryLoadProject = useCallback(() => {
    setRetryProjectLoadTrigger(c => c + 1);
  }, []);

  const [isReconnecting, setIsReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);

  const handleReconnectFromCanvas = useCallback(async () => {
    if (isReconnecting) return;
    setIsReconnecting(true);
    setReconnectError(null);
    try {
      // 1. If we already have a stored refresh_token, try silent Worker refresh first
      if (hasStoredRefreshToken()) {
        const refreshed = await refreshGoogleToken();
        if (refreshed) {
          setProjectDataError(null);
          setReconnectError(null);
          setRetryProjectLoadTrigger(c => c + 1);
          return;
        }
      }
      // 2. If Cloudflare Worker OAuth refresh is configured, use PKCE offline flow for long-lived auto-refresh
      if (isAuthRefreshWorkerReadyCached()) {
        await initiateOAuthPKCE(undefined, user?.email);
        return;
      }
      // 3. Otherwise use GIS popup (auto-falls back to implicit redirect if GIS missing or popup blocked)
      await signInWithGooglePopup(undefined, user?.email);
      setProjectDataError(null);
      setReconnectError(null);
      setRetryProjectLoadTrigger(c => c + 1);
    } catch (err: any) {
      console.warn('Reconnect failed from canvas overlay:', err);
      if (err?.code === 'POPUP_BLOCKED' || err?.code === 'GIS_NOT_LOADED') {
        initiateOAuthImplicit(undefined, user?.email);
        return;
      }
      setReconnectError(err?.message || '彈窗登入失敗，請改用跳轉登入');
    } finally {
      setIsReconnecting(false);
    }
  }, [isReconnecting, user?.email]);

  const handleRedirectReconnect = useCallback(() => {
    setReconnectError(null);
    try {
      if (isAuthRefreshWorkerReadyCached()) {
        void initiateOAuthPKCE(undefined, user?.email);
      } else {
        initiateOAuthImplicit(undefined, user?.email);
      }
    } catch (err: any) {
      setReconnectError(err?.message || '無法啟動跳轉登入');
    }
  }, [user?.email]);

  // Recover GIS script, detect Worker silent-refresh capability, and silently refresh token on wake
  useEffect(() => {
    void checkAuthRefreshWorkerReady();
    const handleWake = () => {
      if (typeof window !== 'undefined' && !window.google?.accounts?.oauth2) {
        void ensureGISLoaded();
      }
      if (document.visibilityState === 'visible' && hasStoredRefreshToken()) {
        const cur = getCurrentUser();
        if (cur && (cur.isExpired || cur.expiresAt - Date.now() < 5 * 60 * 1000)) {
          void refreshGoogleToken();
        }
      }
    };
    handleWake();
    window.addEventListener('online', handleWake);
    document.addEventListener('visibilitychange', handleWake);
    return () => {
      window.removeEventListener('online', handleWake);
      document.removeEventListener('visibilitychange', handleWake);
    };
  }, []);

  // 4. Auto-save graph to Google Sheet (Debounced & Concurrency-Controlled)
  const isSavingSheetRef = useRef(false);
  const lastKnownSheetModifiedTimeRef = useRef<string | null>(null);
  const isRefreshingRemoteGraphRef = useRef(false);
  const pendingSaveRef = useRef<{
    nodes: CanvasNode[];
    boards: BoardMetadata[];
    viewports: Record<string, ViewportState>;
    models: Record<string, string>;
    allowEmpty: boolean;
  } | null>(null);

  const triggerAutoSave = useCallback(
    (
      currentAllNodes: CanvasNode[],
      currentBoards: BoardMetadata[],
      currentViewports: Record<string, ViewportState>,
      currentModels: Record<string, string>,
      allowEmptyNodes: boolean = false
    ) => {
      const proj = currentProjectRef.current;
      if (isProjectBusyRef.current || isInitialLoadRef.current || !proj || loadedProjectIdRef.current !== proj.id) return;
      const token = getAccessToken();
      if (!token || !proj.spreadsheetId) {
        setSyncStatus('offline');
        return;
      }

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }

      // Filter out generating placeholders so sheets only receives finalized nodes
      const persistableNodes = currentAllNodes.filter(n => n.status !== 'generating');

      // Safety check: do not auto-save 0 nodes unless explicitly permitted by deliberate user action
      if (persistableNodes.length === 0 && !allowEmptyNodes) {
        console.warn('triggerAutoSave skipped: 0 persistable nodes and allowEmptyNodes is false.');
        return;
      }

      setSyncStatus('saving');

      // Stash latest state in pending ref
      pendingSaveRef.current = {
        nodes: persistableNodes,
        boards: currentBoards,
        viewports: currentViewports,
        models: currentModels,
        allowEmpty: allowEmptyNodes,
      };

      const executeSave = async () => {
        if (isSavingSheetRef.current) {
          // A save is currently in-flight; it will trigger pendingSave upon completion
          return;
        }

        if (isSheetsRateLimited()) {
          const waitSec = getSheetsRateLimitRemainingSeconds();
          console.warn(`[AutoSave] Rate limit in effect. Postponing save by ${waitSec}s.`);
          saveTimerRef.current = setTimeout(executeSave, Math.max(2000, waitSec * 1000));
          return;
        }

        const args = pendingSaveRef.current;
        if (!args) return;
        pendingSaveRef.current = null;

        isSavingSheetRef.current = true;
        try {
          const currentToken = getAccessToken() || token;
          await saveGraphToSheet(
            currentToken,
            proj.spreadsheetId!,
            args.nodes,
            args.boards,
            args.viewports,
            args.models,
            args.allowEmpty,
            { projectPassword: projectPasswordRef.current }
          );
          setSyncStatus('saved');
          setLastSavedAt(new Date());
          void getFileModifiedTime(currentToken, proj.spreadsheetId!).then(modTime => {
            if (modTime && currentProjectRef.current?.id === proj.id) {
              lastKnownSheetModifiedTimeRef.current = modTime;
            }
          });
        } catch (err) {
          console.error('Failed to auto-save to Google Sheet:', err);
          setSyncStatus('error');
        } finally {
          isSavingSheetRef.current = false;
          // If modifications occurred while this save was executing, schedule the pending save
          if (pendingSaveRef.current) {
            saveTimerRef.current = setTimeout(executeSave, 1500);
          }
        }
      };

      const delay = isSheetsRateLimited()
        ? Math.max(3000, getSheetsRateLimitRemainingSeconds() * 1000)
        : 2500;

      saveTimerRef.current = setTimeout(executeSave, delay);
    },
    []
  );

  // Trigger auto-save whenever nodes change
  const updateNodesAndSave = useCallback(
    (updater: (prev: CanvasNode[]) => CanvasNode[], allowEmptyNodes: boolean = false) => {
      if (isProjectBusyRef.current) return;
      setAllNodes(prevAll => {
        const nextAll = updater(prevAll);
        if (nextAll !== prevAll && !isPerformingHistoryActionRef.current) {
          const snapshot = JSON.parse(JSON.stringify(prevAll));
          const last = undoStackRef.current[undoStackRef.current.length - 1];
          if (!last || JSON.stringify(last) !== JSON.stringify(snapshot)) {
            undoStackRef.current.push(snapshot);
            if (undoStackRef.current.length > 50) {
              undoStackRef.current.shift();
            }
            redoStackRef.current = [];
            setHistoryCounts({
              undo: undoStackRef.current.length,
              redo: 0,
            });
          }
        }
        const updatedViewports = { ...viewportsRef.current, [currentBoardIdRef.current]: viewRef.current };
        const updatedModels = { ...selectedModelsRef.current, [currentBoardIdRef.current]: selectedModelIdRef.current };
        triggerAutoSave(nextAll, boardsRef.current, updatedViewports, updatedModels, allowEmptyNodes);
        return nextAll;
      });
    },
    [triggerAutoSave]
  );

  // Background asset sync engine: uploads any locally-stored image nodes to Google Drive
  const runBackgroundAssetSync = useCallback(
    async (
      token: string,
      project: ProjectMetadata,
      nodesToSync: CanvasNode[],
      options?: { forceVerifyDrive?: boolean }
    ) => {
      const activeToken = (await getValidAccessToken()) || token;
      const folderId =
        project.folderId || (await getFileParentFolderId(activeToken, project.spreadsheetId));
      if (!folderId) return { syncedCount: 0, failedCount: 0 };

      setIsSyncingAssets(true);
      try {
        const { updatedNodes, syncedCount, failedCount, resolvedAssetsFolderId } = await syncUnuploadedImageNodes(
          activeToken,
          folderId,
          project.assetsFolderId,
          nodesToSync,
          undefined,
          options
        );

        const hasChanges = JSON.stringify(updatedNodes) !== JSON.stringify(nodesToSync);
        if (hasChanges) {
          if (resolvedAssetsFolderId && project.assetsFolderId !== resolvedAssetsFolderId) {
            setCurrentProject(prev => (prev ? { ...prev, assetsFolderId: resolvedAssetsFolderId } : prev));
          }
          // Update nodes state and trigger auto-save to Google Sheet
          updateNodesAndSave(current => mergeSyncedImageAssets(current, nodesToSync, updatedNodes));
          if (syncedCount > 0) {
            showToast(
              failedCount > 0
                ? `已補傳 ${syncedCount} 張圖片（${failedCount} 張無法讀取）`
                : `已補傳 ${syncedCount} 張圖片至雲端`,
              failedCount > 0 ? 'warning' : 'success'
            );
          } else if (options?.forceVerifyDrive && failedCount > 0) {
            showToast(`有 ${failedCount} 張雲端缺檔且無本機快取`, 'warning');
          }
        } else if (options?.forceVerifyDrive) {
          showToast(
            failedCount > 0
              ? `有 ${failedCount} 張圖片無法從本機補傳`
              : '已核對完成，所有圖片皆在雲端',
            failedCount > 0 ? 'warning' : 'success'
          );
        }
        return { syncedCount, failedCount };
      } catch (err) {
        console.warn('Background asset sync error:', err);
        if (options?.forceVerifyDrive) {
          showToast('同步至 Google Drive 失敗，請確認登入狀態後重試', 'warning');
        }
        return { syncedCount: 0, failedCount: 0 };
      } finally {
        setIsSyncingAssets(false);
      }
    },
    [updateNodesAndSave, showToast]
  );

  const handleSyncAssetsToDrive = useCallback(async () => {
    const activeToken = (await getValidAccessToken()) || getAccessToken();
    const proj = currentProjectRef.current;
    if (!activeToken || !proj) {
      showToast('請先登入 Google 帳號以同步圖片至雲端硬碟', 'warning');
      return;
    }
    const nodes = allNodesRef.current;
    showToast('正在核對並補傳雲端圖片...');
    await runBackgroundAssetSync(activeToken, proj, nodes, { forceVerifyDrive: true });
  }, [runBackgroundAssetSync, showToast]);

  // Reactive background asset sync: whenever project data is ready, auto-backup unuploaded images
  useEffect(() => {
    if (!currentProject || isLoadingProjectData || isInitialLoadRef.current) return;
    const token = getAccessToken();
    if (!token) return;

    if (unuploadedAssetCount > 0 && !isSyncingAssets) {
      const timer = setTimeout(() => {
        runBackgroundAssetSync(token, currentProject, allNodesRef.current);
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [currentProject?.id, isLoadingProjectData, unuploadedAssetCount, isSyncingAssets, runBackgroundAssetSync]);

  // Automatic deployment update detection: silently reloads idle tabs when a new version is live,
  // or shows a non-intrusive update pill if the user is actively working.
  const [pendingAppUpdateBuildId, setPendingAppUpdateBuildId] = useState<string | null>(null);
  const isBusyForAutoReloadRef = useRef(false);
  isBusyForAutoReloadRef.current = Boolean(
    isSyncingAssets ||
      isLoadingProjectData ||
      isSavingSheetRef.current ||
      saveTimerRef.current ||
      isAnySharedModalOpen() ||
      allNodes.some(n => n.status === 'generating' || (n.type === 'image' && n.variantStatus === 'generating'))
  );

  useEffect(() => {
    let lastCheckedAt = 0;
    const CHECK_COOLDOWN_MS = 60_000;
    const POLL_INTERVAL_MS = 3 * 60_000;

    const runCheck = async (force = false) => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (!force && now - lastCheckedAt < CHECK_COOLDOWN_MS) return;
      lastCheckedAt = now;

      const remoteBuildId = await checkForAppUpdate();
      if (!remoteBuildId) return;

      const busy = Boolean(
        isBusyForAutoReloadRef.current || isSavingSheetRef.current || saveTimerRef.current
      );
      if (!busy && !hasAttemptedAutoReload(remoteBuildId)) {
        const reloaded = await performSafeAutoReload(remoteBuildId);
        if (reloaded) return;
      }
      setPendingAppUpdateBuildId(remoteBuildId);
    };

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void runCheck(false);
      }
    };

    const intervalId = window.setInterval(() => {
      void runCheck(true);
    }, POLL_INTERVAL_MS);

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
    };
  }, []);

  // Remote Google Sheet sync: detect when another device updated this project and reload cleanly
  const refreshProjectFromRemoteIfNewer = useCallback(
    async (tokenOverride?: string, options?: { silent?: boolean }): Promise<CanvasNode[] | null> => {
      const proj = currentProjectRef.current;
      if (!proj?.spreadsheetId) return null;
      if (
        isInitialLoadRef.current ||
        isSavingSheetRef.current ||
        saveTimerRef.current ||
        pendingSaveRef.current ||
        isRefreshingRemoteGraphRef.current
      ) {
        return null;
      }
      if (
        allNodesRef.current.some(
          n => n.status === 'generating' || (n.type === 'image' && n.variantStatus === 'generating')
        )
      ) {
        return null;
      }

      const activeToken = tokenOverride || (await getValidAccessToken()) || getAccessToken();
      if (!activeToken) return null;

      const remoteModTime = await getFileModifiedTime(activeToken, proj.spreadsheetId);
      if (!remoteModTime) return null;

      if (!lastKnownSheetModifiedTimeRef.current) {
        lastKnownSheetModifiedTimeRef.current = remoteModTime;
        return null;
      }

      if (remoteModTime <= lastKnownSheetModifiedTimeRef.current) {
        return null;
      }

      isRefreshingRemoteGraphRef.current = true;
      try {
        const loadedData = await loadGraphFromSheet(activeToken, proj.spreadsheetId);
        // Re-check guards before mutating local state so we never clobber concurrent local edits
        if (
          currentProjectRef.current?.id !== proj.id ||
          isSavingSheetRef.current ||
          saveTimerRef.current ||
          pendingSaveRef.current
        ) {
          return null;
        }

        const loadedBoards =
          loadedData.boards.length > 0
            ? loadedData.boards
            : [{ id: DEFAULT_BOARD_ID, name: 'MAIN', createdAt: new Date().toISOString() }];

        setBoards(loadedBoards);
        boardsRef.current = loadedBoards;
        if (!loadedBoards.some(b => b.id === currentBoardIdRef.current)) {
          setActiveBoardId(loadedBoards[0].id);
        }
        setAllNodes(loadedData.nodes);
        allNodesRef.current = loadedData.nodes;
        lastKnownSheetModifiedTimeRef.current = remoteModTime;
        setLastSavedAt(new Date());
        setSyncStatus('saved');
        // Clear any stale rescue banner counts produced against the older node list
        setRescuableAssets([]);
        if (!options?.silent) {
          showToast('已同步其他裝置的最新更新', 'info');
        }
        return loadedData.nodes;
      } catch (err) {
        console.warn('Failed to refresh remote project graph:', err);
        return null;
      } finally {
        isRefreshingRemoteGraphRef.current = false;
      }
    },
    [showToast]
  );

  // When returning to an already-open tab on another device, pull newer cloud Sheet changes automatically
  useEffect(() => {
    let lastCheckedAt = 0;
    const CHECK_COOLDOWN_MS = 30_000;

    const handleResumeCheck = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastCheckedAt < CHECK_COOLDOWN_MS) return;
      lastCheckedAt = now;
      if (isLoadingProjectData || isSyncingAssets) return;
      void refreshProjectFromRemoteIfNewer();
    };

    document.addEventListener('visibilitychange', handleResumeCheck);
    window.addEventListener('focus', handleResumeCheck);
    return () => {
      document.removeEventListener('visibilitychange', handleResumeCheck);
      window.removeEventListener('focus', handleResumeCheck);
    };
  }, [isLoadingProjectData, isSyncingAssets, refreshProjectFromRemoteIfNewer]);

  const updateNode = useCallback(
    (id: string, updates: Partial<CanvasNode>) => {
      updateNodesAndSave(prevNodes =>
        prevNodes.map(n => (n.id === id ? ({ ...n, ...updates, updatedAt: Date.now() } as CanvasNode) : n))
      );
    },
    [updateNodesAndSave]
  );

  const updateMultipleNodes = useCallback(
    (batchUpdates: { id: string; updates: Partial<CanvasNode> }[]) => {
      const updateMap = new Map(batchUpdates.map(u => [u.id, u.updates]));
      updateNodesAndSave(prevNodes =>
        prevNodes.map(n => {
          const upd = updateMap.get(n.id);
          return upd ? ({ ...n, ...upd, updatedAt: Date.now() } as CanvasNode) : n;
        })
      );
    },
    [updateNodesAndSave]
  );

  const addNode = useCallback(
    <T extends CanvasNode>(newNode: T, autoSelect: boolean = true) => {
      const targetBoardId = newNode.boardId || currentBoardIdRef.current;
      const targetBoard = boardsRef.current.find(b => b.id === targetBoardId);
      if (targetBoard?.isCensored && !isCensoredUnlockedRef.current) {
        showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
        return;
      }
      const nodeWithBoard: CanvasNode = {
        ...newNode,
        boardId: targetBoardId,
      };
      updateNodesAndSave(prev => [...prev, nodeWithBoard]);
      if (autoSelect) {
        setSelectedNodeIds(new Set([newNode.id]));
      }
    },
    [updateNodesAndSave, showToast]
  );

  // Multi-Board Handlers
  const handleSelectBoard = (newBoardId: string) => {
    if (isProjectBusy || newBoardId === activeBoardId) return;

    if (currentProject) {
      try {
        localStorage.setItem(`ai_mix_board_last_board_${currentProject.id}`, newBoardId);
      } catch {}
    }

    const updatedViewports = { ...viewports, [currentBoardId]: view };
    const updatedModels = { ...selectedModels, [currentBoardId]: selectedModelId };

    setViewports(updatedViewports);
    setSelectedModels(updatedModels);

    setActiveBoardId(newBoardId);
    setSelectedNodeIds(new Set());

    const targetView = updatedViewports[newBoardId] || { x: 0, y: 0, zoom: 1 };
    setView(targetView);

    const targetModel = migrateOldModelId(updatedModels[newBoardId] || DEFAULT_MODEL_ID);
    setSelectedModelId(targetModel);
  };

  const handleAddBoard = (name?: string) => {
    if (isProjectBusy) return;
    const newId = `board_${Date.now()}`;
    const newName = name?.trim() || `Board ${boards.length + 1}`;
    const newBoard: BoardMetadata = {
      id: newId,
      name: newName,
      createdAt: new Date().toISOString(),
    };

    if (currentProject) {
      try {
        localStorage.setItem(`ai_mix_board_last_board_${currentProject.id}`, newId);
      } catch {}
    }

    const updatedBoards = [...boards, newBoard];
    const updatedViewports = { ...viewports, [currentBoardId]: view, [newId]: { x: 0, y: 0, zoom: 1 } };
    const updatedModels = { ...selectedModels, [currentBoardId]: selectedModelId, [newId]: DEFAULT_MODEL_ID };

    setBoards(updatedBoards);
    setViewports(updatedViewports);
    setSelectedModels(updatedModels);
    setActiveBoardId(newId);
    setView({ x: 0, y: 0, zoom: 1 });
    setSelectedModelId(DEFAULT_MODEL_ID);
    setSelectedNodeIds(new Set());

    triggerAutoSave(allNodes, updatedBoards, updatedViewports, updatedModels);
  };

  const handleRenameBoard = (boardId: string, newName: string) => {
    if (isProjectBusy) return;
    const targetBoard = boards.find(b => b.id === boardId);
    if (targetBoard?.isCensored && !isCensoredUnlocked) {
      showToast('機敏畫布鎖定中，無法重新命名', 'warning');
      return;
    }
    const updatedBoards = boards.map(b => (b.id === boardId ? { ...b, name: newName, updatedAt: new Date().toISOString() } : b));
    setBoards(updatedBoards);
    triggerAutoSave(allNodes, updatedBoards, viewports, selectedModels);
  };

  const handleDeleteBoard = (boardId: string) => {
    if (isProjectBusy) return;
    const targetBoard = boards.find(b => b.id === boardId);
    if (targetBoard?.isCensored && !isCensoredUnlocked) {
      showToast('機敏畫布鎖定中，無法刪除', 'warning');
      return;
    }
    if (boards.length <= 1) {
      showToast('畫布至少需保留一個分頁，無法刪除！');
      return;
    }

    const boardName = targetBoard?.name || '畫布分頁';

    const updatedBoards = boards.filter(b => b.id !== boardId);
    const updatedNodes = allNodes.filter(n => (n.boardId || boards[0]?.id) !== boardId);
    const remainingViewports = { ...viewports };
    delete remainingViewports[boardId];
    const remainingModels = { ...selectedModels };
    delete remainingModels[boardId];

    setBoards(updatedBoards);
    setAllNodes(updatedNodes);
    setViewports(remainingViewports);
    setSelectedModels(remainingModels);

    if (currentBoardId === boardId) {
      const nextActiveId = updatedBoards[0].id;
      if (currentProject) {
        try {
          localStorage.setItem(`ai_mix_board_last_board_${currentProject.id}`, nextActiveId);
        } catch {}
      }
      setActiveBoardId(nextActiveId);
      setView(remainingViewports[nextActiveId] || { x: 0, y: 0, zoom: 1 });
      setSelectedModelId(remainingModels[nextActiveId] || DEFAULT_MODEL_ID);
      setSelectedNodeIds(new Set());
    }

    triggerAutoSave(updatedNodes, updatedBoards, remainingViewports, remainingModels);
    showToast(`已成功刪除畫布分頁「${boardName}」`);
  };

  const handleToggleCensoredBoard = (boardId: string) => {
    if (isProjectBusy) return;
    const targetBoard = boards.find(b => b.id === boardId);
    if (!targetBoard) return;

    if (targetBoard.isCensored && !isCensoredUnlocked) {
      setIsUnlockModalOpen(true);
      showToast('請先輸入密碼解鎖後方可解除機敏保護', 'info');
      return;
    }

    const willBeCensored = !targetBoard.isCensored;
    const updatedBoards = boards.map(b =>
      b.id === boardId
        ? { ...b, isCensored: willBeCensored, updatedAt: new Date().toISOString() }
        : b
    );

    setBoards(updatedBoards);
    triggerAutoSave(allNodes, updatedBoards, viewports, selectedModels);

    if (willBeCensored) {
      showToast(`畫布「${targetBoard.name}」已設為機敏保護`, 'info');
      if (!projectPassword) {
        setIsPasswordModalOpen(true);
      }
    } else {
      showToast(`畫布「${targetBoard.name}」已解除機敏保護`, 'info');
    }
  };

  const isCoarsePointerDevice = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;

  const handleUnlockCensored = useCallback((enteredPassword: string): boolean => {
    if (document.hidden || (!isCoarsePointerDevice() && !document.hasFocus())) return false;
    const curPassword = projectPasswordRef.current;
    if (!curPassword || enteredPassword.trim() === curPassword.trim()) {
      setIsCensoredUnlocked(true);
      showToast('機敏畫布已解鎖', 'success');
      return true;
    }
    return false;
  }, [showToast]);

  const handleSetProjectPassword = async (newPassword: string) => {
    const lockVersion = censoredLockVersionRef.current;
    const trimmed = newPassword.trim();
    setProjectPassword(trimmed);
    projectPasswordRef.current = trimmed;
    const token = getAccessToken();
    const proj = currentProjectRef.current;
    if (token && proj?.spreadsheetId) {
      await saveProjectPasswordToSheet(token, proj.spreadsheetId, trimmed);
    }
    // A save finishing after focus loss must not undo the automatic lock.
    const hasActiveFocus = isCoarsePointerDevice() || document.hasFocus();
    const canUnlock = lockVersion === censoredLockVersionRef.current &&
      proj?.id === currentProjectRef.current?.id && !document.hidden && hasActiveFocus;
    setIsCensoredUnlocked(canUnlock);
    showToast(canUnlock ? '專案保護密碼已儲存並解鎖' : '專案保護密碼已儲存，請重新解鎖', 'success');
  };

  const lockCensoredSession = useCallback(() => {
    censoredLockVersionRef.current += 1;
    isCensoredUnlockedRef.current = false;
    isCurrentBoardLockedRef.current = isCurrentBoardCensoredRef.current;
    isRescueLockedRef.current = boardsRef.current.some(board => board.isCensored);
    setIsCensoredUnlocked(false);
    setIsUnlockModalOpen(false);
    setIsPasswordModalOpen(false);
    setInfoModalNode(null);
    setIsRescueModalOpen(false);
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) lockCensoredSession();
    };
    const handleWindowBlur = () => {
      // On touch/mobile devices (coarse pointer), dismissing the virtual keyboard or
      // password autofill sheet fires window.blur even while the user stays on the page.
      // Switching apps/tabs on mobile reliably triggers visibilitychange (document.hidden) / pagehide.
      if (isCoarsePointerDevice()) return;
      lockCensoredSession();
    };
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('pagehide', lockCensoredSession);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (document.hidden || (!isCoarsePointerDevice() && !document.hasFocus())) lockCensoredSession();
    return () => {
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('pagehide', lockCensoredSession);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [lockCensoredSession]);

  const handleToggleLockSession = useCallback(() => {
    if (isCensoredUnlockedRef.current) {
      lockCensoredSession();
      showToast('機敏畫布已鎖定', 'info');
    } else {
      setIsUnlockModalOpen(true);
    }
  }, [lockCensoredSession, showToast]);

  // Duplicate node: creates a new node pointing to the EXACT same asset without cloning file
  const handleDuplicateNode = useCallback(
    (nodeToDuplicate: CanvasNode) => {
      if (isCurrentBoardLockedRef.current) {
        showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
        return;
      }
      const newId = Date.now().toString();
      const shift = 30;
      const boardId = currentBoardIdRef.current;

      if (nodeToDuplicate.type === 'image') {
        const img = nodeToDuplicate as ImageNode;
        const duplicatedImageNode: ImageNode = {
          ...img,
          id: newId,
          x: img.x + shift,
          y: img.y + shift,
          boardId,
          content: img.content,
          driveFileId: img.driveFileId,
          originalFileName: img.originalFileName,
          driveViewLink: img.driveViewLink,
          createdAt: Date.now(),
        };
        addNode(duplicatedImageNode);
      } else {
        const txt = nodeToDuplicate as TextNode;
        const duplicatedTextNode: TextNode = {
          ...txt,
          id: newId,
          x: txt.x + shift,
          y: txt.y + shift,
          boardId,
          createdAt: Date.now(),
        };
        addNode(duplicatedTextNode);
      }
    },
    [addNode, showToast]
  );

  const handleDeleteNodes = useCallback(
    (nodeIdsToDelete: string[]) => {
      if (nodeIdsToDelete.length === 0) return;
      if (isCurrentBoardLockedRef.current) {
        showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
        return;
      }
      const deleteSet = new Set(nodeIdsToDelete);
      const curAllNodes = allNodesRef.current;

      // Immediately set deleting status on all target nodes
      setDeletingNodeIds(new Set(nodeIdsToDelete));

      // Find deleted media nodes (image or video)
      const deletedMediaNodes = expandImageVariantNodes(curAllNodes.filter(node => deleteSet.has(node.id))).filter(
        n => (n.type === 'image' || n.type === 'video') && (n as ImageNode | VideoNode).driveFileId
      ) as (ImageNode | VideoNode)[];

      // Check which driveFileIds will have 0 references across ALL boards in the project
      const remainingNodes = expandImageVariantNodes(curAllNodes.filter(n => !deleteSet.has(n.id)));
      const orphanMap = new Map<string, string>();

      deletedMediaNodes.forEach(media => {
        const fileId = media.driveFileId!;
        const remainingCount = remainingNodes.filter(
          n => (n.type === 'image' || n.type === 'video') && (n as ImageNode | VideoNode).driveFileId === fileId
        ).length;

        if (remainingCount === 0 && !orphanMap.has(fileId)) {
          orphanMap.set(fileId, media.originalFileName || `asset_${fileId.slice(0, 6)}.${media.type === 'video' ? 'mp4' : 'png'}`);
        }
      });

      const executeCanvasDelete = (orphanCleanedCount?: number) => {
        updateNodesAndSave(prev => prev.filter(n => !deleteSet.has(n.id)), true);
        setSelectedNodeIds(prev => {
          const next = new Set(prev);
          nodeIdsToDelete.forEach(id => next.delete(id));
          return next;
        });
        setDeletingNodeIds(new Set());
        if (orphanCleanedCount && orphanCleanedCount > 0) {
          showToast(`已成功刪除 ${nodeIdsToDelete.length} 個節點，並將 ${orphanCleanedCount} 個檔案移至雲端垃圾桶！`);
        } else {
          showToast(`已成功刪除 ${nodeIdsToDelete.length} 個節點`);
        }
      };

      if (orphanMap.size > 0) {
        const token = getAccessToken();
        const orphanList = Array.from(orphanMap.entries()).map(([fileId, fileName]) => ({
          fileId,
          fileName,
        }));

        setOrphanAssetModal({
          orphanFiles: orphanList,
          deletingIndex: null,
          onChoose: async choice => {
            if (choice === null) {
              // Abort: nothing leaves the canvas or Drive.
              setOrphanAssetModal(null);
              setDeletingNodeIds(new Set());
              return;
            }
            if (choice === 'keep') {
              setOrphanAssetModal(null);
              executeCanvasDelete();
              showToast(`已自畫布移除 ${nodeIdsToDelete.length} 個節點 (保留雲端檔案)`);
              return;
            }
            if (token) {
              for (let i = 0; i < orphanList.length; i++) {
                setOrphanAssetModal(prev => (prev ? { ...prev, deletingIndex: i } : null));
                try {
                  await deleteAssetFromDrive(token, orphanList[i].fileId);
                } catch (delErr) {
                  console.warn('Failed to delete orphan file from Drive:', orphanList[i].fileId, delErr);
                }
              }
            }
            setOrphanAssetModal(null);
            executeCanvasDelete(orphanList.length);
          },
        });
      } else {
        executeCanvasDelete();
      }
    },
    [updateNodesAndSave, showToast]
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      handleDeleteNodes([nodeId]);
    },
    [handleDeleteNodes]
  );

  // Shared by the toolbar and the canvas context menu.
  const confirmClearCanvas = useCallback(async () => {
    const count = currentBoardNodes.length;
    const choice = await confirm({
      title: t('canvas.clearConfirmTitle', locale),
      message: t('canvas.clearConfirmMessage', locale).replace('{count}', String(count)),
      confirmLabel: t('canvas.clearConfirmAction', locale),
      destructive: true,
    });
    if (choice) handleDeleteNodes(currentBoardNodes.map(n => n.id));
  }, [confirm, currentBoardNodes, handleDeleteNodes, locale]);

  // Canvas View & Interactions (Marquee Box Selection & Multi-Node Dragging)
  const rafIdRef = useRef<number | null>(null);
  const pointerPosRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const wheelSaveTimerRef = useRef<NodeJS.Timeout | null>(null);

  const cancelActiveNodeDrag = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const drag = dragInfoRef.current;
    if (drag?.type === 'drag_node' && drag.nodes) {
      // Snap any DOM-mutated node transforms cleanly back to their pre-pinch positions
      drag.nodes.forEach((startPos, id) => {
        const el = document.querySelector(`[data-node-id="${id}"]`) as HTMLElement | null;
        if (el) {
          el.style.transform = `translate3d(${startPos.x}px, ${startPos.y}px, 0)`;
        }
      });
    }
    dragInfoRef.current = null;
    setMarqueeBox(null);
  }, []);

  const handleCanvasPointerDownCapture = useCallback(
    (e: React.PointerEvent) => {
      if (isProjectBusyRef.current) return;
      if ((e.target as HTMLElement)?.closest?.('[data-canvas-overlay]')) return;
      if (e.pointerType !== 'touch') return;

      // A primary touch pointer ALWAYS begins a brand-new 1-finger gesture;
      // any leftover entries in activeTouchPointersRef are guaranteed stale ghosts (e.g. missed pointerup).
      if (e.isPrimary) {
        activeTouchPointersRef.current.clear();
        pinchStateRef.current = null;
      }

      // If no finger is currently down and the user tapped an interactive control inside a node,
      // don't register it as a canvas touch pointer.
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
        // Stop Finger 2+ in capture phase so it never triggers node select/drag/resize/buttons
        e.stopPropagation();
      }
    },
    [clearCanvasLongPress, cancelActiveNodeDrag]
  );

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (isProjectBusyRef.current) return;
    if ((e.target as HTMLElement)?.closest?.('[data-canvas-overlay]')) return;

    // Multi-touch is already intercepted in capture phase; guard here as well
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

    // Pan mode with spacebar (any mouse button), middle mouse (button 1), or right click (button 2)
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
      // Touch long-press on empty canvas opens canvas context menu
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
          setContextMenu({
            isOpen: true,
            position: { x: startX, y: startY },
            targetType: 'canvas',
          });
        }, 450);
      }

      const shouldPanEmptyCanvas =
        isCurrentBoardLockedRef.current ||
        (e.pointerType === 'touch' && touchCanvasModeRef.current === 'pan');

      if (shouldPanEmptyCanvas) {
        // In locked read-only mode or mobile Pan mode, single-finger drag pans canvas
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

      // Capture pointer so marquee selection continues smoothly even when
      // moving over bottom toolbars, tabs, or outside canvas area
      try {
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      } catch {}

      // Marquee box selection on left click empty canvas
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
  }, []);

  const handleNodeDragStart = useCallback((e: React.PointerEvent, nodeId: string) => {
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

    // Only update ref, do not trigger a React state change if selection hasn't changed
    selectedNodeIdsRef.current = targetSelection;

    const cBoardId = currentBoardIdRef.current;
    const bId = boardsRef.current[0]?.id || DEFAULT_BOARD_ID;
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
  }, [cancelActiveNodeDrag]);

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
      const bId = boardsRef.current[0]?.id || DEFAULT_BOARD_ID;
      const cNodes = allNodesRef.current.filter(n => (n.boardId || bId) === cBoardId);

      cNodes.forEach(node => {
        const nodeMaxX = node.x + node.width;
        const nodeMaxY = node.y + node.height;
        const isInsideOrIntersect =
          node.x <= worldMaxX &&
          nodeMaxX >= worldMinX &&
          node.y <= worldMaxY &&
          nodeMaxY >= worldMinY;
        if (isInsideOrIntersect) {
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
      // Require a 10px touch dead-zone before moving a node so 2-finger pinch jitter never drags nodes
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

      // Instead of setAllNodes, we directly mutate the DOM styles for smooth 60fps drag
      posMap.forEach((pos, id) => {
        const el = document.querySelector(`[data-node-id="${id}"]`) as HTMLElement;
        if (el) {
          el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
        }
      });
      drag.currentPositions = posMap;
    }
  }, []);

  const handleTouchPinchMove = useCallback((pointerId: number, clientX: number, clientY: number): boolean => {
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
  }, []);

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
          // Quick tap on empty canvas in mobile pan mode clears node selection
          setSelectedNodeIds(new Set());
        } else {
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: viewRef.current }));
        }
      } else if (lastDrag?.type === 'drag_node') {
        if (lastDrag.currentPositions) {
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
            setAllNodes(prev => {
              if (!isPerformingHistoryActionRef.current) {
                const snapshot = JSON.parse(JSON.stringify(prev));
                const last = undoStackRef.current[undoStackRef.current.length - 1];
                if (!last || JSON.stringify(last) !== JSON.stringify(snapshot)) {
                  undoStackRef.current.push(snapshot);
                  if (undoStackRef.current.length > 50) {
                    undoStackRef.current.shift();
                  }
                  redoStackRef.current = [];
                  setHistoryCounts({
                    undo: undoStackRef.current.length,
                    redo: 0,
                  });
                }
              }
              const nextNodes = prev.map(n => {
                const newPos = finalPositions.get(n.id);
                return newPos ? { ...n, x: newPos.x, y: newPos.y } : n;
              });
              setTimeout(() => {
                triggerAutoSave(nextNodes, boardsRef.current, viewportsRef.current, selectedModelsRef.current);
              }, 0);
              return nextNodes;
            });
          }
        }
      }

      dragInfoRef.current = null;
      setMarqueeBox(null);
      setIsPanning(false);
      canvasRef.current?.classList.remove('cursor-grabbing');
    },
    [processPointerMove, triggerAutoSave]
  );

  // Global pointer event handlers ensuring drag gestures are silky smooth and never lost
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
      // Note: pointerdown fires before touchstart on Chrome/Safari, so when 1 physical finger is down,
      // activeTouchPointersRef legitimately has size 1. Only purge if stale ghosts caused size > 1.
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
  }, [processPointerMove, handlePointerUp, handleTouchPinchMove]);

  // Canvas Native Wheel & Pinch-to-Zoom / Pan Handler with { passive: false }
  // Attaching directly with { passive: false } guarantees that e.preventDefault()
  // stops the browser from zooming the outer UI/page on trackpad pinch.
  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;

    const handleCanvasWheel = (e: WheelEvent) => {
      e.preventDefault();
      const isPinchOrCtrl = e.ctrlKey || e.metaKey;

      if (isPinchOrCtrl) {
        // Smooth exponential zoom for pinch gesture or Ctrl/Cmd + wheel
        const normalizedDelta = Math.max(-80, Math.min(80, e.deltaY));
        const zoomFactor = Math.exp(-normalizedDelta * 0.003);
        const curView = viewRef.current;
        const newZoom = Math.max(0.1, Math.min(5, curView.zoom * zoomFactor));

        const rect = canvasEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        const worldX = (mouseX - curView.x) / curView.zoom;
        const worldY = (mouseY - curView.y) / curView.zoom;

        const newX = mouseX - worldX * newZoom;
        const newY = mouseY - worldY * newZoom;

        const newView = { x: newX, y: newY, zoom: newZoom };
        viewRef.current = newView;
        setView(newView);

        if (wheelSaveTimerRef.current) clearTimeout(wheelSaveTimerRef.current);
        wheelSaveTimerRef.current = setTimeout(() => {
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
        }, 150);
      } else {
        // Two-finger trackpad panning or Shift+wheel horizontal panning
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
  }, []);

  // Global prevention of outer browser UI zoom (e.g. pinch gesture outside canvas, Safari gestures)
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

  const handleSelectNode = useCallback((id: string, shiftKey: boolean) => {
    if (isSpacePressedRef.current || isCurrentBoardLockedRef.current) return;
    setSelectedNodeIds(prev => {
      const newSelection = new Set(prev);
      if (shiftKey) {
        newSelection.has(id) ? newSelection.delete(id) : newSelection.add(id);
      } else {
        if (prev.size === 1 && prev.has(id)) {
          return prev;
        }
        return new Set([id]);
      }
      return newSelection;
    });
  }, []);

  const getCanvasCoords = (clientX: number, clientY: number) => {
    if (!canvasRef.current) return { x: 0, y: 0 };
    const rect = canvasRef.current.getBoundingClientRect();
    const x = (clientX - rect.left - view.x) / view.zoom;
    const y = (clientY - rect.top - view.y) / view.zoom;
    return { x, y };
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent) => {
    if (isProjectBusy || isSpacePressedRef.current || isSpacePressed || isCurrentBoardLockedRef.current) return;
    if ((e.target as HTMLElement).closest('[data-node-id]')) return;

    const { x, y } = getCanvasCoords(e.clientX, e.clientY);
    const newNodeId = Date.now().toString();
    const newNode: TextNode = {
      id: newNodeId,
      type: 'text',
      x,
      y,
      width: 220,
      height: 70,
      rotation: 0,
      boardId: currentBoardId,
      content: '點此輸入提示詞或文字...',
      createdAt: Date.now(),
    };
    addNode(newNode);
  };

  // Upload image file at specific canvas coords (or center if omitted)
  const handleUploadImageFile = useCallback(
    async (file: File, targetCoords?: { x: number; y: number }) => {
      if (isProjectBusy) return;
      if (isCurrentBoardLockedRef.current) {
        showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
        return;
      }
      const token = getAccessToken();
      const initialCoords = targetCoords || getCanvasCoords(window.innerWidth / 2, window.innerHeight / 2);
      const id = Date.now().toString();

      // Store locally in IndexedDB first for instant UI response
      await storeImage(id, file);

      const base64 = await blobToBase64(file);
      const img = new Image();
      img.onload = async () => {
        const defaultSize = getDefaultNodeSize();
        const fitted = fitDimensions(img.width, img.height, defaultSize.width, defaultSize.height, false);
        const width = fitted.width;
        const height = fitted.height;
        const { x, y } = targetCoords || findOpenPosition(initialCoords.x, initialCoords.y, width, height, currentBoardNodes);

        let driveFileId = id;
        let driveViewLink: string | undefined;

        // If connected to Google Drive, upload file into project's assets folder
        const activeToken = (await getValidAccessToken()) || getAccessToken() || token;
        const targetProj = currentProjectRef.current || currentProject;
        const projFolderId =
          targetProj?.folderId ||
          (activeToken && targetProj?.spreadsheetId
            ? await getFileParentFolderId(activeToken, targetProj.spreadsheetId)
            : null);

        if (activeToken && projFolderId) {
          try {
            const assetsFolderId =
              targetProj?.assetsFolderId ||
              (await ensureAssetsFolder(activeToken, projFolderId));
            const uploaded = await uploadAssetToDrive(
              activeToken,
              assetsFolderId,
              file,
              file.name || `image_${id}.png`
            );
            driveFileId = uploaded.fileId;
            driveViewLink = uploaded.webViewLink;

            if (driveFileId !== id) {
              await storeImage(driveFileId, file, undefined, true);
              await storeImage(id, file, undefined, true);
              nodeObjectUrlCache.set(driveFileId, base64);
              nodeObjectUrlCache.set(id, base64);
            }
          } catch (uploadErr) {
            console.warn('Upload to Google Drive assets failed, stored locally:', uploadErr);
          }
        }

        const newNode: ImageNode = {
          id,
          type: 'image',
          x,
          y,
          width,
          height,
          rotation: 0,
          boardId: currentBoardId,
          content: driveFileId,
          driveFileId,
          originalFileName: file.name,
          driveViewLink,
          createdAt: Date.now(),
        };

        addNode(newNode);
      };
      img.src = base64;
    },
    [isProjectBusy, currentBoardNodes, currentProject, addNode, currentBoardId, view]
  );

  // Drag-and-Drop Image Files onto Canvas
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isProjectBusy || isCurrentBoardLockedRef.current) return;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDraggingFileOver(true);
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDraggingFileOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFileOver(false);
    if (isProjectBusy) return;
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
      return;
    }

    const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
    if (files.length === 0) return;

    const dropCoords = getCanvasCoords(e.clientX, e.clientY);

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const offset = i * 35;
      const targetCoords = { x: dropCoords.x + offset, y: dropCoords.y + offset };
      await handleUploadImageFile(file, targetCoords);
    }
  };

  const handleCut = useCallback(async (targetNodeIds?: string[]) => {
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
      return;
    }
    const idsToCut = targetNodeIds && targetNodeIds.length > 0 ? new Set(targetNodeIds) : selectedNodeIds;
    if (idsToCut.size === 0) return;
    const selectedNodes = currentBoardNodes.filter(n => idsToCut.has(n.id));
    if (selectedNodes.length === 0) return;

    const idsArray = Array.from(idsToCut);
    const clipPayload: ClipboardPayload = {
      clipId: `aimix_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      nodes: selectedNodes,
      isCut: true,
      sourceProjectId: currentProject?.id,
      sourceSpreadsheetId: currentProject?.spreadsheetId,
      sourceNodeIds: idsArray,
    };

    setCopiedNodesClipboard(selectedNodes);
    setCutNodeIds(new Set(idsToCut));
    setClipboardMeta(clipPayload);
    showToast(`已剪下 ${selectedNodes.length} 個物件 (前往目標位置按 Cmd+V 貼上)`);

    try {
      await copyNodesToClipboard(selectedNodes, clipPayload);
    } catch (e) {
      console.warn('Clipboard write warning:', e);
    }
  }, [selectedNodeIds, currentBoardNodes, currentProject?.id, currentProject?.spreadsheetId, showToast]);

  const handleCopy = useCallback(async (targetNodeIds?: string[]) => {
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，無法複製內容', 'warning');
      return;
    }
    const idsToCopy = targetNodeIds && targetNodeIds.length > 0 ? new Set(targetNodeIds) : selectedNodeIds;
    if (idsToCopy.size === 0) return;
    const selectedNodes = currentBoardNodes.filter(n => idsToCopy.has(n.id));
    if (selectedNodes.length === 0) return;

    const clipPayload: ClipboardPayload = {
      clipId: `aimix_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      nodes: selectedNodes,
      isCut: false,
      sourceProjectId: currentProject?.id,
      sourceSpreadsheetId: currentProject?.spreadsheetId,
      sourceNodeIds: Array.from(idsToCopy),
    };

    setCutNodeIds(new Set()); // Cancel any pending cut
    clearInternalCutState();
    setCopiedNodesClipboard(selectedNodes);
    setClipboardMeta(clipPayload);

    try {
      const res = await copyNodesToClipboard(selectedNodes, clipPayload);
      if (res?.message) {
        showToast(res.message, res.success ? 'success' : 'warning');
      } else {
        showToast(`已複製 ${selectedNodes.length} 個物件`);
      }
    } catch {
      showToast('系統剪貼簿寫入失敗，仍可在畫布內貼上', 'warning');
    }
  }, [selectedNodeIds, currentBoardNodes, currentProject?.id, currentProject?.spreadsheetId, showToast]);

  const handlePasteNodes = useCallback((targetCoords?: { x: number; y: number }) => {
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
      return false;
    }
    const payload = getInternalClipboardPayload() || clipboardMeta;
    let nodesToPaste = payload?.nodes || copiedNodesClipboard;

    if (!nodesToPaste || nodesToPaste.length === 0) return false;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    nodesToPaste.forEach(n => {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    });

    const origCenterX = (minX + maxX) / 2;
    const origCenterY = (minY + maxY) / 2;
    const targetCenter = targetCoords || getCanvasCoords(window.innerWidth / 2, window.innerHeight / 2);

    const newSelectedIds = new Set<string>();
    const newPastedNodes: CanvasNode[] = [];
    const sourceNodeIds = payload?.sourceNodeIds || Array.from(cutNodeIds);
    const isMovingCut = Boolean(
      (payload?.isCut || cutNodeIds.size > 0) && sourceNodeIds.length > 0
    );
    const isCrossProject = Boolean(
      isMovingCut && payload?.sourceProjectId && payload.sourceProjectId !== currentProject?.id
    );

    nodesToPaste.forEach((node, idx) => {
      const newId = `${Date.now()}_${idx}_${Math.random().toString(36).substr(2, 5)}`;
      const relX = node.x - origCenterX;
      const relY = node.y - origCenterY;

      const pastedNode: CanvasNode = {
        ...node,
        id: newId,
        x: Math.round(targetCenter.x + relX),
        y: Math.round(targetCenter.y + relY),
        boardId: currentBoardId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      newPastedNodes.push(pastedNode);
      newSelectedIds.add(newId);
    });

    if (isMovingCut) {
      if (isCrossProject && payload?.sourceSpreadsheetId) {
        // Cross-project Cut -> Paste:
        // 1. Add new nodes to the active project
        updateNodesAndSave(prev => [...prev, ...newPastedNodes]);

        // 2. Remove original cut nodes from the source project Google Sheet
        const token = getAccessToken();
        const srcSpreadsheetId = payload.sourceSpreadsheetId;
        const srcNodeIds = sourceNodeIds;
        if (token && srcSpreadsheetId) {
          removeNodesFromProjectSpreadsheet(token, srcSpreadsheetId, srcNodeIds)
            .then(success => {
              if (success) {
                console.log(`Successfully removed ${srcNodeIds.length} cut nodes from source project sheet`);
              }
            })
            .catch(err => {
              console.warn('Failed to remove cut nodes from source project:', err);
            });
        }
        showToast(`已自原專案移動 ${newPastedNodes.length} 個物件至此專案`);
      } else {
        // Same-project Cut -> Paste: remove original cut nodes and append new ones
        const cutIdsSnapshot = new Set(sourceNodeIds);
        updateNodesAndSave(prev => [
          ...prev.filter(n => !cutIdsSnapshot.has(n.id)),
          ...newPastedNodes,
        ]);
        showToast(`已移動 ${newPastedNodes.length} 個物件`);
      }

      setCutNodeIds(new Set());
      clearInternalCutState();
      setClipboardMeta(prev => (prev ? { ...prev, isCut: false } : null));
    } else {
      updateNodesAndSave(prev => [...prev, ...newPastedNodes]);
      showToast(`已貼上 ${newPastedNodes.length} 個物件`);
    }

    setSelectedNodeIds(newSelectedIds);
    return true;
  }, [
    clipboardMeta,
    copiedNodesClipboard,
    cutNodeIds,
    currentProject?.id,
    currentBoardId,
    getCanvasCoords,
    updateNodesAndSave,
    showToast,
  ]);

  const handlePasteFromContextMenu = useCallback(async () => {
    if (isCurrentBoardLockedRef.current) return;
    const coords = getCanvasCoords(contextMenu.position.x, contextMenu.position.y);
    const payload = getInternalClipboardPayload();

    // 1. Try reading system clipboard for external images first
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          let isInternalMarker = false;
          if (item.types.includes('text/plain')) {
            try {
              const textBlob = await item.getType('text/plain');
              const textStr = await textBlob.text();
              isInternalMarker = isInternalNodeClipboardText(textStr);
            } catch {}
          }

          if (!isInternalMarker) {
            for (const type of item.types) {
              if (type.startsWith('image/')) {
                const blob = await item.getType(type);
                const file = new File([blob], `pasted_${Date.now()}.png`, { type });
                await handleUploadImageFile(file, coords);
                showToast('已貼上圖片');
                return;
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('System clipboard image read failed (lack permission or not focused):', err);
    }

    // 2. Try pasting internal canvas nodes
    if (payload && payload.nodes && payload.nodes.length > 0) {
      const didPasteNodes = handlePasteNodes(coords);
      if (didPasteNodes) {
        return;
      }
    }

    // 3. Fallback: try reading system text
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim() && !isInternalNodeClipboardText(text)) {
          addNode({
            id: Date.now().toString(),
            type: 'text',
            x: coords.x,
            y: coords.y,
            width: 220,
            height: 100,
            rotation: 0,
            boardId: currentBoardId,
            content: text.trim(),
            createdAt: Date.now(),
          });
          showToast('已貼上文字');
          return;
        }
      }
    } catch (err) {
      console.warn('Clipboard text read error:', err);
    }
  }, [
    contextMenu.position,
    getCanvasCoords,
    handlePasteNodes,
    handleUploadImageFile,
    addNode,
    currentBoardId,
    showToast,
  ]);

  const handlePaste = useCallback(
    async (e: ClipboardEvent) => {
      if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') {
        return;
      }
      if (isCurrentBoardLockedRef.current) {
        showToast('機敏畫布鎖定中，處於唯讀狀態', 'warning');
        return;
      }
      e.preventDefault();

      const initialCoords = getCanvasCoords(window.innerWidth / 2, window.innerHeight / 2);
      const payload = getInternalClipboardPayload();

      // Check for image files/items in system clipboard
      const files = Array.from(e.clipboardData?.files || []);
      const imageFiles = files.filter(f => f.type.startsWith('image/'));

      const items = Array.from(e.clipboardData?.items || []);
      const imageItems = items.filter(it => it.type.startsWith('image/'));

      const text = e.clipboardData?.getData('text/plain') || '';
      const isInternalMarker = isInternalNodeClipboardText(text);

      // 1. If system clipboard contains image(s) and it is NOT an internal node copy:
      // This handles external screenshots, browser "Copy Image", and image files from Finder!
      if ((imageFiles.length > 0 || imageItems.length > 0) && !isInternalMarker) {
        const filesToUpload: File[] = [];
        if (imageFiles.length > 0) {
          filesToUpload.push(...imageFiles);
        } else {
          for (const it of imageItems) {
            const f = it.getAsFile();
            if (f) filesToUpload.push(f);
          }
        }

        if (filesToUpload.length > 0) {
          for (let i = 0; i < filesToUpload.length; i++) {
            const file = filesToUpload[i];
            const offsetCoords = {
              x: initialCoords.x + i * 40,
              y: initialCoords.y + i * 40,
            };
            await handleUploadImageFile(file, offsetCoords);
          }
          showToast(filesToUpload.length === 1 ? '已貼上圖片' : `已貼上 ${filesToUpload.length} 張圖片`);
          return;
        }
      }

      // 2. If it's an internal node copy or active cut:
      if (isInternalMarker || payload?.isCut || cutNodeIds.size > 0) {
        const didPaste = handlePasteNodes();
        if (didPaste) return;
      }

      // 3. If there is external plain text in clipboard:
      if (text && text.trim() && !isInternalMarker) {
        const width = 220;
        const height = 100;
        const { x, y } = findOpenPosition(initialCoords.x, initialCoords.y, width, height, currentBoardNodes);
        addNode({
          id: Date.now().toString(),
          type: 'text',
          x,
          y,
          width,
          height,
          rotation: 0,
          boardId: currentBoardId,
          content: text.trim(),
          createdAt: Date.now(),
        });
        showToast('已貼上文字');
        return;
      }

      // 4. Fallback: try pasting any stored canvas nodes
      if (payload && payload.nodes && payload.nodes.length > 0) {
        const didPaste = handlePasteNodes();
        if (didPaste) return;
      }
    },
    [
      cutNodeIds,
      handlePasteNodes,
      getCanvasCoords,
      currentBoardNodes,
      addNode,
      currentBoardId,
      handleUploadImageFile,
      showToast,
    ]
  );

  // Execute Generation (Concurrent & Non-blocking)
  const handleExecute = useCallback(() => {
    if (selectedNodeIds.size === 0 || isCurrentBoardLockedRef.current) return;
    setError(null);

    // 1. Snapshot selection and environment for this generation job
    const capturedSelectedNodes = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
    if (capturedSelectedNodes.length === 0) return;

    const hasImageSelection = capturedSelectedNodes.some(n => n.type === 'image');
    let capturedModelId = selectedModelId;
    let modelInfo = getModelById(capturedModelId);
    const isTargetVideo = Boolean(modelInfo?.capabilities?.supportsVideoOutput || modelInfo?.category === 'video');

    // If reference images are passed but model doesn't support image or video output, route to image generation model
    if (hasImageSelection && !modelInfo.capabilities.supportsImageOutput && !isTargetVideo) {
      capturedModelId = DEFAULT_MODEL_ID;
      modelInfo = getModelById(capturedModelId);
      showToast(`選取了參考圖，已自動使用多模態生圖模型 (${modelInfo.name}) 生成圖像`);
    }

    const capturedBoardId = currentBoardId;
    const token = getAccessToken();

    // 2. Build prompt snippet / summary for the placeholder card
    const textSnippets = capturedSelectedNodes
      .filter(n => n.type === 'text')
      .map(n => (n as TextNode).content.trim())
      .filter(Boolean);
    const imageCount = capturedSelectedNodes.filter(n => n.type === 'image').length;

    let promptSnippet = '';
    if (textSnippets.length > 0) {
      promptSnippet = textSnippets.join('; ');
      if (imageCount > 0) {
        promptSnippet += ` (+${imageCount} 張圖)`;
      }
    } else if (imageCount > 0) {
      promptSnippet = isTargetVideo ? `${imageCount} 張參考圖片生成影片` : `${imageCount} 張參考圖片合成`;
    } else {
      promptSnippet = isTargetVideo ? 'AI 影片生成' : 'AI 圖像合成生成';
    }

    if (promptSnippet.length > 80) {
      promptSnippet = promptSnippet.slice(0, 77) + '...';
    }

    const capturedParams = { ...modelParamsRef.current };

    // 3. Determine open position for the placeholder node
    const defaultSize = getDefaultNodeSize();
    let placeholderWidth = isTargetVideo ? 480 : (defaultSize.width || 384);
    let placeholderHeight = isTargetVideo ? 270 : (defaultSize.height || 384);

    const reqRatio = capturedParams?.aspectRatio || (isTargetVideo ? '16:9' : 'auto');
    let effectiveRatioStr = reqRatio;

    const refImageNode = capturedSelectedNodes.find(n => n.type === 'image' || n.type === 'video');
    if (effectiveRatioStr === 'auto') {
      if (refImageNode && refImageNode.width > 0 && refImageNode.height > 0) {
        effectiveRatioStr = isTargetVideo
          ? findClosestAspectRatio(refImageNode.width, refImageNode.height, ['16:9', '9:16', '1:1', '4:3'])
          : findClosestAspectRatio(refImageNode.width, refImageNode.height, ['1:1', '3:4', '4:3', '9:16', '16:9']);
      } else {
        effectiveRatioStr = isTargetVideo ? '16:9' : '1:1';
      }
    }

    if (effectiveRatioStr && effectiveRatioStr.includes(':')) {
      const [rw, rh] = effectiveRatioStr.split(':').map(Number);
      if (rw > 0 && rh > 0) {
        const ratioVal = rw / rh;
        if (isTargetVideo) {
          if (ratioVal >= 1) {
            placeholderWidth = 480;
            placeholderHeight = Math.round(480 / ratioVal);
          } else {
            placeholderHeight = 480;
            placeholderWidth = Math.round(480 * ratioVal);
          }
        } else {
          const maxDim = defaultSize.width || 384;
          if (ratioVal >= 1) {
            placeholderWidth = maxDim;
            placeholderHeight = Math.round(maxDim / ratioVal);
          } else {
            placeholderHeight = maxDim;
            placeholderWidth = Math.round(maxDim * ratioVal);
          }
        }
      }
    }

    const initialCoords = getCanvasCoords(window.innerWidth / 2, window.innerHeight / 2);
    let anchorX = initialCoords.x;
    let anchorY = initialCoords.y;

    if (capturedSelectedNodes.length > 0) {
      // Place right next to the selected nodes
      const maxX = Math.max(...capturedSelectedNodes.map(n => n.x + n.width));
      const avgY = capturedSelectedNodes.reduce((acc, n) => acc + n.y, 0) / capturedSelectedNodes.length;
      anchorX = maxX + 40;
      anchorY = avgY;
    }

    const { x, y } = findOpenPosition(
      anchorX,
      anchorY,
      placeholderWidth,
      placeholderHeight,
      currentBoardNodes
    );

    const jobId = `gen_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    const sourceDetails: SourceDetail[] = capturedSelectedNodes.map(n => ({
      id: n.id,
      type: n.type,
      content: n.type === 'text' ? (n as TextNode).content : undefined,
      driveFileId: (n.type === 'image' || n.type === 'video') ? (n as ImageNode).driveFileId || n.content : undefined,
      originalFileName: (n.type === 'image' || n.type === 'video') ? (n as ImageNode).originalFileName : undefined,
      imageEdits: n.type === 'image' ? n.imageEdits : undefined,
    }));

    // 4. Create and place the placeholder node immediately
    const placeholderNode: CanvasNode = {
      id: jobId,
      type: isTargetVideo ? 'video' : 'image',
      x,
      y,
      width: placeholderWidth,
      height: placeholderHeight,
      rotation: 0,
      boardId: capturedBoardId,
      content: '',
      status: 'generating',
      generationPrompt: promptSnippet,
      generationModel: modelInfo?.name || capturedModelId,
      generationModelId: capturedModelId,
      generationSourceIds: capturedSelectedNodes.map(n => n.id),
      generationSourceDetails: sourceDetails,
      generationParams: capturedParams,
      createdAt: Date.now(),
    };

    // Add placeholder without deselecting user's current selection,
    // so they can immediately send another job or modify prompt!
    addNode(placeholderNode, false);
    setActiveJobCount(c => c + 1);

    // 5. Run async generation in the background without blocking the user
    (async () => {
      try {
        const result = await generateFromNodes(capturedSelectedNodes, capturedModelId, capturedParams);

        if (result.type === 'video') {
          if (result.blob) {
            const newVideoBlob = result.blob;
            await storeImage(jobId, newVideoBlob);

            let driveFileId = jobId;
            let driveViewLink: string | undefined;

            // Upload generated video asset to Google Drive project assets folder if connected
            const activeToken = (await getValidAccessToken()) || getAccessToken() || token;
            const targetProj = currentProjectRef.current || currentProject;
            const projFolderId =
              targetProj?.folderId ||
              (activeToken && targetProj?.spreadsheetId
                ? await getFileParentFolderId(activeToken, targetProj.spreadsheetId)
                : null);

            if (activeToken && projFolderId) {
              try {
                const assetsFolderId =
                  targetProj?.assetsFolderId ||
                  (await ensureAssetsFolder(activeToken, projFolderId));
                const uploaded = await uploadAssetToDrive(
                  activeToken,
                  assetsFolderId,
                  newVideoBlob,
                  `video_gen_${jobId}.mp4`
                );
                driveFileId = uploaded.fileId;
                driveViewLink = uploaded.webViewLink;

                if (driveFileId !== jobId) {
                  await storeImage(driveFileId, newVideoBlob, undefined, true);
                  await storeImage(jobId, newVideoBlob, undefined, true);
                }
              } catch (uploadErr) {
                console.warn('Drive upload failed for generated video:', uploadErr);
              }
            }

            // Pre-populate memory ObjectURL cache
            const objectUrl = URL.createObjectURL(newVideoBlob);
            nodeObjectUrlCache.set(driveFileId, objectUrl);
            nodeObjectUrlCache.set(jobId, objectUrl);

            updateNodesAndSave(prev => {
              const exists = prev.some(n => n.id === jobId);
              if (!exists) return prev;
              return prev.map(node => {
                if (node.id !== jobId) return node;
                return {
                  ...node,
                  type: 'video',
                  width: node.width || 480,
                  height: node.height || 270,
                  content: driveFileId,
                  driveFileId,
                  originalFileName: `video_${jobId}.mp4`,
                  driveViewLink,
                  status: 'idle',
                  errorMessage: undefined,
                  updatedAt: Date.now(),
                };
              });
            });
          } else if (result.url) {
            const targetUrl = result.url;
            nodeObjectUrlCache.set(jobId, targetUrl);

            // Immediate update so user sees the video straight away
            updateNodesAndSave(prev => {
              const exists = prev.some(n => n.id === jobId);
              if (!exists) return prev;
              return prev.map(node => {
                if (node.id !== jobId) return node;
                return {
                  ...node,
                  type: 'video',
                  width: node.width || 480,
                  height: node.height || 270,
                  content: targetUrl,
                  driveFileId: undefined,
                  originalFileName: `video_${jobId}.mp4`,
                  driveViewLink: targetUrl,
                  status: 'idle',
                  errorMessage: undefined,
                  updatedAt: Date.now(),
                };
              });
            });

            // Asynchronously fetch blob via CORS proxy and upload to Google Drive
            (async () => {
              try {
                const fetchedBlob = await fetchImageBlob(targetUrl);
                if (!fetchedBlob) return;

                const videoBlob = fetchedBlob.type?.includes('video')
                  ? fetchedBlob
                  : new Blob([fetchedBlob], { type: 'video/mp4' });

                await storeImage(jobId, videoBlob);
                const objectUrl = URL.createObjectURL(videoBlob);
                nodeObjectUrlCache.set(jobId, objectUrl);

                const activeToken = (await getValidAccessToken()) || getAccessToken() || token;
                const targetProj = currentProjectRef.current || currentProject;
                const projFolderId =
                  targetProj?.folderId ||
                  (activeToken && targetProj?.spreadsheetId
                    ? await getFileParentFolderId(activeToken, targetProj.spreadsheetId)
                    : null);

                let driveFileId = jobId;
                let driveViewLink = targetUrl;

                if (activeToken && projFolderId) {
                  const assetsFolderId =
                    targetProj?.assetsFolderId ||
                    (await ensureAssetsFolder(activeToken, projFolderId));
                  const uploaded = await uploadAssetToDrive(
                    activeToken,
                    assetsFolderId,
                    videoBlob,
                    `video_gen_${jobId}.mp4`
                  );
                  driveFileId = uploaded.fileId;
                  driveViewLink = uploaded.webViewLink || targetUrl;

                  if (driveFileId !== jobId) {
                    await storeImage(driveFileId, videoBlob, undefined, true);
                    await storeImage(jobId, videoBlob, undefined, true);
                    nodeObjectUrlCache.set(driveFileId, objectUrl);
                  }
                }

                updateNodesAndSave(prev => {
                  const exists = prev.some(n => n.id === jobId);
                  if (!exists) return prev;
                  return prev.map(node => {
                    if (node.id !== jobId) return node;
                    return {
                      ...node,
                      type: 'video',
                      content: driveFileId,
                      driveFileId: driveFileId !== jobId ? driveFileId : undefined,
                      driveViewLink,
                      updatedAt: Date.now(),
                    };
                  });
                });
              } catch (driveErr) {
                console.warn('Background video fetch/upload to Drive failed:', driveErr);
              }
            })();
          }
        } else if (result.type === 'image') {
          const variant = await saveGeneratedImage(result, placeholderNode as ImageNode, currentProject);
          updateNodesAndSave(previous => previous.map(node => node.id === jobId && node.type === 'image'
            ? { ...appendImageVariant(node, variant), updatedAt: Date.now() } : node));
        } else {
          // Text output from reasoning model
          updateNodesAndSave(prev => {
            const exists = prev.some(n => n.id === jobId);
            if (!exists) return prev;
            return prev.map(node => {
              if (node.id !== jobId) return node;
              return {
                ...node,
                type: 'text',
                content: result.text,
                status: 'idle',
                errorMessage: undefined,
                updatedAt: Date.now(),
              };
            });
          });
        }
      } catch (err: any) {
        console.error('Generation Error for job:', jobId, err);
        const errorMsg = err.message || '生成失敗，請檢查 API Key 或選取節點。';
        updateNodesAndSave(prev => {
          const exists = prev.some(n => n.id === jobId);
          if (!exists) return prev;
          return prev.map(node => {
            if (node.id !== jobId) return node;
            return {
              ...node,
              status: 'error',
              errorMessage: errorMsg,
              generationPrompt: (node as ImageNode).generationPrompt || promptSnippet,
              generationModel: (node as ImageNode).generationModel || (modelInfo?.name || capturedModelId),
              generationModelId: (node as ImageNode).generationModelId || capturedModelId,
              generationSourceIds: (node as ImageNode).generationSourceIds || capturedSelectedNodes.map(n => n.id),
              updatedAt: Date.now(),
            };
          });
        });
      } finally {
        setActiveJobCount(c => Math.max(0, c - 1));
      }
    })();
  }, [
    selectedNodeIds,
    currentBoardNodes,
    selectedModelId,
    currentProject,
    addNode,
    currentBoardId,
    getCanvasCoords,
    updateNodesAndSave,
  ]);

  // Successful image regeneration is additive: the chosen representative stays visible throughout.
  const handleRegenerateImageNode = useCallback(async (nodeId: string) => {
    const target = allNodesRef.current.find(node => node.id === nodeId);
    if (!target || target.type !== 'image' || isCurrentBoardLockedRef.current || target.status === 'generating' || variantGenerationJobs.current.has(nodeId)) return;
    const sources = getGenerationSources(target, allNodesRef.current);
    if (!sources.length) { showToast('找不到原始生成輸入或提示詞，請重新選取來源生成。'); return; }
    const modelId = target.generationModelId || selectedModelId;
    const params = target.generationParams || getModelParams(modelId);
    const project = currentProjectRef.current;
    variantGenerationJobs.current.add(nodeId);
    setActiveJobCount(count => count + 1);
    updateNodesAndSave(previous => previous.map(node => node.id === nodeId && node.type === 'image' ? {
      ...node, variants: getImageVariants(node), activeVariantId: node.activeVariantId || getImageVariants(node)[0]?.id,
      variantStatus: 'generating', variantError: undefined, status: node.content ? 'idle' : 'generating', errorMessage: undefined,
    } : node));
    try {
      const result = await generateFromNodes(sources, modelId, params);
      if (result.type !== 'image') throw new Error('模型未回傳圖片，請選擇圖片生成模型。');
      const variant = await saveGeneratedImage(result, { ...target, generationModelId: modelId, generationParams: params }, project);
      updateNodesAndSave(previous => previous.map(node => node.id === nodeId && node.type === 'image'
        ? { ...appendImageVariant(node, variant), updatedAt: Date.now() } : node));
      showToast('已保存新的 variant，可在 Info 選為代表圖片。', 'success');
    } catch (error) {
      const message = (error as Error).message || '重新生成失敗，請重試。';
      updateNodesAndSave(previous => previous.map(node => node.id === nodeId && node.type === 'image'
        ? { ...node, variantStatus: undefined, variantError: message, status: node.content ? 'idle' : 'error',
          errorMessage: node.content ? undefined : message } : node));
      showToast(message, 'warning');
    } finally {
      variantGenerationJobs.current.delete(nodeId);
      setActiveJobCount(count => Math.max(0, count - 1));
    }
  }, [selectedModelId, updateNodesAndSave, showToast]);

  // Retry a failed generation node
  const handleRetryNode = useCallback(
    async (nodeId: string) => {
      const targetNode = allNodesRef.current.find(n => n.id === nodeId);
      if (targetNode?.type === 'image') { await handleRegenerateImageNode(nodeId); return; }
      if (!targetNode || targetNode.status !== 'error') return;

      setError(null);

      // 1. Identify model to use
      let targetModelId = targetNode.generationModelId || selectedModelId;
      let modelInfo = getModelById(targetModelId);
      targetModelId = modelInfo?.id || targetModelId;
      const isTargetVideo = targetNode.type === 'video' || Boolean(modelInfo?.capabilities?.supportsVideoOutput || modelInfo?.category === 'video');


      // 2. Identify source nodes
      const sourceIds = new Set(targetNode.generationSourceIds || []);
      let sourceNodes = allNodesRef.current.filter(n => sourceIds.has(n.id));

      // Reconstruct missing source nodes from generationSourceDetails if available
      if (targetNode.generationSourceDetails && targetNode.generationSourceDetails.length > 0) {
        const foundIds = new Set(sourceNodes.map(n => n.id));
        for (const detail of targetNode.generationSourceDetails) {
          if (!foundIds.has(detail.id)) {
            if ((detail.type === 'image' || detail.type === 'video') && (detail.driveFileId || detail.content)) {
              const fileId = detail.driveFileId || detail.content!;
              sourceNodes.push({
                id: detail.id,
                type: detail.type,
                x: targetNode.x,
                y: targetNode.y,
                width: 300,
                height: 300,
                rotation: 0,
                boardId: targetNode.boardId,
                content: fileId,
                driveFileId: fileId,
                originalFileName: detail.originalFileName,
                ...(detail.type === 'image' ? { imageEdits: detail.imageEdits } : {}),
                createdAt: Date.now(),
              } as CanvasNode);
              foundIds.add(detail.id);
            } else if (detail.type === 'text' && detail.content) {
              sourceNodes.push({
                id: detail.id,
                type: 'text',
                x: targetNode.x,
                y: targetNode.y,
                width: 200,
                height: 50,
                rotation: 0,
                boardId: targetNode.boardId,
                content: detail.content,
                createdAt: Date.now(),
              });
              foundIds.add(detail.id);
            }
          }
        }
      }

      sourceNodes = sourceNodes.map(source => {
        const detail = targetNode.generationSourceDetails?.find(item => item.id === source.id);
        return source.type === 'image' && detail ? { ...source, imageEdits: detail.imageEdits } : source;
      });

      // If source nodes no longer exist, use the saved prompt snippet as fallback text input
      if (sourceNodes.length === 0 && targetNode.generationPrompt) {
        const syntheticPromptNode: TextNode = {
          id: `prompt_${nodeId}`,
          type: 'text',
          x: targetNode.x,
          y: targetNode.y,
          width: 200,
          height: 50,
          rotation: 0,
          content: targetNode.generationPrompt,
          boardId: targetNode.boardId,
          createdAt: Date.now(),
        };
        sourceNodes = [syntheticPromptNode];
      }

      if (sourceNodes.length === 0) {
        showToast('找不到此節點當初生成時的輸入內容或提示詞，無法重試');
        return;
      }

      // 3. Mark node as generating & clear error
      updateNodesAndSave(prev =>
        prev.map(n => {
          if (n.id !== nodeId) return n;
          return {
            ...n,
            status: 'generating',
            errorMessage: undefined,
            generationModel: modelInfo?.name || targetModelId,
            generationModelId: targetModelId,
            updatedAt: Date.now(),
          };
        })
      );

      setActiveJobCount(c => c + 1);
      showToast('已開始重試生成節點...');

      // 4. Run async generation
      (async () => {
        const token = getAccessToken();
        const defaultSize = getDefaultNodeSize();

        try {
          const retryParams = (targetNode as any)?.generationParams || getModelParams(targetModelId);
          const result = await generateFromNodes(sourceNodes, targetModelId, retryParams);

          if (result.type === 'video') {
            if (result.blob) {
              const newVideoBlob = result.blob;
              await storeImage(nodeId, newVideoBlob);

              let driveFileId = nodeId;
              let driveViewLink: string | undefined;

              const activeToken = (await getValidAccessToken()) || getAccessToken() || token;
              const targetProj = currentProjectRef.current || currentProject;
              const projFolderId =
                targetProj?.folderId ||
                (activeToken && targetProj?.spreadsheetId
                  ? await getFileParentFolderId(activeToken, targetProj.spreadsheetId)
                  : null);

              if (activeToken && projFolderId) {
                try {
                  const assetsFolderId =
                    targetProj?.assetsFolderId ||
                    (await ensureAssetsFolder(activeToken, projFolderId));
                  const uploaded = await uploadAssetToDrive(
                    activeToken,
                    assetsFolderId,
                    newVideoBlob,
                    `video_gen_${nodeId}.mp4`
                  );
                  driveFileId = uploaded.fileId;
                  driveViewLink = uploaded.webViewLink;

                  if (driveFileId !== nodeId) {
                    await storeImage(driveFileId, newVideoBlob, undefined, true);
                    await storeImage(nodeId, newVideoBlob, undefined, true);
                  }
                } catch (uploadErr) {
                  console.warn('Drive upload failed for retried video:', uploadErr);
                }
              }

              const objectUrl = URL.createObjectURL(newVideoBlob);
              nodeObjectUrlCache.set(driveFileId, objectUrl);
              nodeObjectUrlCache.set(nodeId, objectUrl);

              updateNodesAndSave(prev => {
                const exists = prev.some(n => n.id === nodeId);
                if (!exists) return prev;
                return prev.map(node => {
                  if (node.id !== nodeId) return node;
                  return {
                    ...node,
                    type: 'video',
                    width: 480,
                    height: 270,
                    content: driveFileId,
                    driveFileId: driveFileId !== nodeId ? driveFileId : undefined,
                    originalFileName: `video_${nodeId}.mp4`,
                    driveViewLink,
                    status: 'idle',
                    errorMessage: undefined,
                    updatedAt: Date.now(),
                  };
                });
              });
              showToast('影片節點重試生成成功！');
            } else if (result.url) {
              const targetUrl = result.url;
              nodeObjectUrlCache.set(nodeId, targetUrl);
              updateNodesAndSave(prev => {
                const exists = prev.some(n => n.id === nodeId);
                if (!exists) return prev;
                return prev.map(node => {
                  if (node.id !== nodeId) return node;
                  return {
                    ...node,
                    type: 'video',
                    width: 480,
                    height: 270,
                    content: targetUrl,
                    driveFileId: undefined,
                    originalFileName: `video_${nodeId}.mp4`,
                    driveViewLink: targetUrl,
                    status: 'idle',
                    errorMessage: undefined,
                    updatedAt: Date.now(),
                  };
                });
              });
              showToast('影片節點重試生成成功！');

              (async () => {
                try {
                  const fetchedBlob = await fetchImageBlob(targetUrl);
                  if (!fetchedBlob) return;

                  const videoBlob = fetchedBlob.type?.includes('video')
                    ? fetchedBlob
                    : new Blob([fetchedBlob], { type: 'video/mp4' });

                  await storeImage(nodeId, videoBlob);
                  const objectUrl = URL.createObjectURL(videoBlob);
                  nodeObjectUrlCache.set(nodeId, objectUrl);

                  const activeToken = (await getValidAccessToken()) || getAccessToken() || token;
                  const targetProj = currentProjectRef.current || currentProject;
                  const projFolderId =
                    targetProj?.folderId ||
                    (activeToken && targetProj?.spreadsheetId
                      ? await getFileParentFolderId(activeToken, targetProj.spreadsheetId)
                      : null);

                  let driveFileId = nodeId;
                  let driveViewLink = targetUrl;

                  if (activeToken && projFolderId) {
                    const assetsFolderId =
                      targetProj?.assetsFolderId ||
                      (await ensureAssetsFolder(activeToken, projFolderId));
                    const uploaded = await uploadAssetToDrive(
                      activeToken,
                      assetsFolderId,
                      videoBlob,
                      `video_gen_${nodeId}.mp4`
                    );
                    driveFileId = uploaded.fileId;
                    driveViewLink = uploaded.webViewLink || targetUrl;

                    if (driveFileId !== nodeId) {
                      await storeImage(driveFileId, videoBlob, undefined, true);
                      await storeImage(nodeId, videoBlob, undefined, true);
                      nodeObjectUrlCache.set(driveFileId, objectUrl);
                    }
                  }

                  updateNodesAndSave(prev => {
                    const exists = prev.some(n => n.id === nodeId);
                    if (!exists) return prev;
                    return prev.map(node => {
                      if (node.id !== nodeId) return node;
                      return {
                        ...node,
                        type: 'video',
                        content: driveFileId,
                        driveFileId: driveFileId !== nodeId ? driveFileId : undefined,
                        driveViewLink,
                        status: 'idle',
                        errorMessage: undefined,
                        updatedAt: Date.now(),
                      };
                    });
                  });
                } catch (driveErr) {
                  console.warn('Background retry video fetch/upload to Drive failed:', driveErr);
                }
              })();
            }
          } else if (result.type === 'image') {
            const variant = await saveGeneratedImage(result, { ...targetNode, type: 'image' } as ImageNode, currentProject);
            updateNodesAndSave(previous => previous.map(node => node.id === nodeId
              ? { ...applyImageVariant({ ...node, type: 'image', variants: [variant] } as ImageNode, variant), updatedAt: Date.now() } : node));
          } else {
            // Text output
            updateNodesAndSave(prev => {
              const exists = prev.some(n => n.id === nodeId);
              if (!exists) return prev;
              return prev.map(node => {
                if (node.id !== nodeId) return node;
                return {
                  ...node,
                  type: 'text',
                  content: result.text,
                  status: 'idle',
                  errorMessage: undefined,
                  updatedAt: Date.now(),
                };
              });
            });
            showToast('節點重試生成成功！');
          }
        } catch (err: any) {
          console.error('Retry generation error for node:', nodeId, err);
          const errorMsg = err.message || '重試失敗，請檢查 API Key 或網路設定。';
          updateNodesAndSave(prev => {
            const exists = prev.some(n => n.id === nodeId);
            if (!exists) return prev;
            return prev.map(node => {
              if (node.id !== nodeId) return node;
              return {
                ...node,
                status: 'error',
                errorMessage: errorMsg,
                updatedAt: Date.now(),
              };
            });
          });
          showToast('重試生成失敗：' + (err.message || '未知錯誤'));
        } finally {
          setActiveJobCount(c => Math.max(0, c - 1));
        }
      })();
    },
    [selectedModelId, currentProject, updateNodesAndSave, showToast, handleRegenerateImageNode]
  );

  // Retry all selected nodes that are in error state
  const handleRetrySelectedErrorNodes = useCallback(() => {
    const errorNodes = currentBoardNodes.filter(n => selectedNodeIds.has(n.id) && n.status === 'error');
    if (errorNodes.length === 0) return;
    errorNodes.forEach(n => handleRetryNode(n.id));
  }, [currentBoardNodes, selectedNodeIds, handleRetryNode]);

  const fitToView = useCallback((targetNodes?: CanvasNode[]) => {
    const nodesToFit = targetNodes && targetNodes.length > 0
      ? targetNodes
      : (selectedNodeIds.size > 0
          ? currentBoardNodes.filter(n => selectedNodeIds.has(n.id))
          : currentBoardNodes);

    if (!canvasRef.current || nodesToFit.length === 0) {
      const defaultView = { x: 0, y: 0, zoom: 1 };
      setView(defaultView);
      setViewports(prev => ({ ...prev, [currentBoardId]: defaultView }));
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    nodesToFit.forEach(node => {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + node.width);
      maxY = Math.max(maxY, node.y + node.height);
    });

    const contentWidth = Math.max(20, maxX - minX);
    const contentHeight = Math.max(20, maxY - minY);
    const contentCenterX = (minX + maxX) / 2;
    const contentCenterY = (minY + maxY) / 2;

    const rect = canvasRef.current.getBoundingClientRect();
    const screenWidth = rect.width || window.innerWidth;
    const screenHeight = rect.height || window.innerHeight;

    const paddingX = Math.min(120, screenWidth * 0.1);
    const paddingY = Math.min(100, screenHeight * 0.1);
    const availableWidth = Math.max(50, screenWidth - paddingX * 2);
    const availableHeight = Math.max(50, screenHeight - paddingY * 2);

    const zoomX = availableWidth / contentWidth;
    const zoomY = availableHeight / contentHeight;
    const optimalZoom = Math.min(zoomX, zoomY, 1.2);
    const clampedZoom = Math.max(0.04, Math.min(3, optimalZoom));

    const newX = (screenWidth / 2) - (contentCenterX * clampedZoom);
    const newY = (screenHeight / 2) - (contentCenterY * clampedZoom);

    const newView: ViewportState = {
      x: Math.round(newX),
      y: Math.round(newY),
      zoom: parseFloat(clampedZoom.toFixed(3)),
    };

    setView(newView);
    setViewports(prev => ({ ...prev, [currentBoardId]: newView }));
  }, [currentBoardNodes, selectedNodeIds, currentBoardId]);

  // History Action Handlers (Undo / Redo)
  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0 || isCurrentBoardLockedRef.current) return;
    const previousState = undoStackRef.current.pop();
    if (!previousState) return;

    redoStackRef.current.push(JSON.parse(JSON.stringify(allNodesRef.current)));
    if (redoStackRef.current.length > 50) {
      redoStackRef.current.shift();
    }
    setHistoryCounts({
      undo: undoStackRef.current.length,
      redo: redoStackRef.current.length,
    });

    isPerformingHistoryActionRef.current = true;
    try {
      setAllNodes(previousState);
      allNodesRef.current = previousState;
      const existingIds = new Set(previousState.map(n => n.id));
      setSelectedNodeIds(prev => {
        const next = new Set<string>();
        for (const id of prev) {
          if (existingIds.has(id)) next.add(id);
        }
        selectedNodeIdsRef.current = next;
        return next;
      });
      triggerAutoSave(previousState, boardsRef.current, viewportsRef.current, selectedModelsRef.current, true);
      showToast('已復原 (Undo)');
    } finally {
      isPerformingHistoryActionRef.current = false;
    }
  }, [triggerAutoSave, showToast]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0 || isCurrentBoardLockedRef.current) return;
    const nextState = redoStackRef.current.pop();
    if (!nextState) return;

    undoStackRef.current.push(JSON.parse(JSON.stringify(allNodesRef.current)));
    if (undoStackRef.current.length > 50) {
      undoStackRef.current.shift();
    }
    setHistoryCounts({
      undo: undoStackRef.current.length,
      redo: redoStackRef.current.length,
    });

    isPerformingHistoryActionRef.current = true;
    try {
      setAllNodes(nextState);
      allNodesRef.current = nextState;
      const existingIds = new Set(nextState.map(n => n.id));
      setSelectedNodeIds(prev => {
        const next = new Set<string>();
        for (const id of prev) {
          if (existingIds.has(id)) next.add(id);
        }
        selectedNodeIdsRef.current = next;
        return next;
      });
      triggerAutoSave(nextState, boardsRef.current, viewportsRef.current, selectedModelsRef.current, true);
      showToast('已重做 (Redo)');
    } finally {
      isPerformingHistoryActionRef.current = false;
    }
  }, [triggerAutoSave, showToast]);

  // Alignment and Distribution Handlers
  const handleAlignNodes = useCallback(
    (type: AlignType) => {
      const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
      if (selected.length <= 1) return;
      alignNodes(selected, type, updateMultipleNodes);
      const names: Record<AlignType, string> = {
        left: '靠左對齊',
        center: '水平置中',
        right: '靠右對齊',
        top: '靠頂對齊',
        middle: '垂直置中',
        bottom: '靠底對齊',
      };
      showToast(`已套用${names[type] || '對齊'}`);
    },
    [currentBoardNodes, selectedNodeIds, updateMultipleNodes, showToast]
  );

  const handleDistributeNodes = useCallback(
    (type: DistributeType) => {
      const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
      if (selected.length <= 2) return;
      distributeNodes(selected, type, updateMultipleNodes);
      showToast(`已套用${type === 'horizontal' ? '水平' : '垂直'}等距分佈`);
    },
    [currentBoardNodes, selectedNodeIds, updateMultipleNodes, showToast]
  );

  // Minimap Navigation Handler
  const handlePanTo = useCallback((worldX: number, worldY: number) => {
    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const currentZoom = viewRef.current.zoom;
    const newX = screenW / 2 - worldX * currentZoom;
    const newY = screenH / 2 - worldY * currentZoom;
    const newView = { ...viewRef.current, x: Math.round(newX), y: Math.round(newY) };
    viewRef.current = newView;
    setView(newView);
    setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isInputActive =
        document.activeElement?.tagName === 'TEXTAREA' ||
        document.activeElement?.tagName === 'INPUT' ||
        (document.activeElement as HTMLElement)?.isContentEditable;

      const isAnyModalOpen =
        isModelModalOpen ||
        isProjectModalOpen ||
        isAuthModalOpen ||
        isRescueModalOpen ||
        isPasswordModalOpen ||
        Boolean(infoModalNode) ||
        Boolean(orphanAssetModal) ||
        isAnySharedModalOpen();
      // Dialogs own the keyboard while open (Modal handles Escape / Tab itself).
      if (isAnyModalOpen) return;

      // Toggle Censored Lock / Unlock with Alt+L or Cmd+Shift+L
      if (
        (e.altKey && e.key.toLowerCase() === 'l') ||
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'l')
      ) {
        e.preventDefault();
        handleToggleLockSession();
        return;
      }

      // When current board is locked, prevent all modification shortcuts (Undo, Redo, Cut, Copy, Paste, Delete, Duplicate, Execute, Auto-Arrange, Select-All)
      if (isCurrentBoardLockedRef.current) {
        if (
          ((e.metaKey || e.ctrlKey) &&
            (e.key.toLowerCase() === 'z' ||
              e.key.toLowerCase() === 'y' ||
              e.key.toLowerCase() === 'd' ||
              e.key.toLowerCase() === 'x' ||
              e.key.toLowerCase() === 'c' ||
              e.key.toLowerCase() === 'v' ||
              e.key.toLowerCase() === 'a')) ||
          e.key === 'Delete' ||
          e.key === 'Backspace' ||
          (e.key === 'Enter' && e.shiftKey) ||
          (e.altKey && e.key.toLowerCase() === 'g')
        ) {
          e.preventDefault();
          return;
        }
      }

      // Space key for panning cursor - completely enter pan mode
      if (e.code === 'Space' && !isInputActive) {
        e.preventDefault();
        if (!isSpacePressedRef.current) {
          isSpacePressedRef.current = true;
          setIsSpacePressed(true);
        }
        return;
      }

      // Undo with Cmd+Z / Ctrl+Z (without Shift)
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        if (!isInputActive) {
          e.preventDefault();
          handleUndo();
          return;
        }
      }

      // Redo with Cmd+Shift+Z / Ctrl+Shift+Z / Ctrl+Y
      if (
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z') ||
        (!e.metaKey && e.ctrlKey && e.key.toLowerCase() === 'y')
      ) {
        if (!isInputActive) {
          e.preventDefault();
          handleRedo();
          return;
        }
      }

      // Toggle Inspector with Cmd+I / Ctrl+I
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        if (!isInputActive) {
          e.preventDefault();
          handleToggleInspector();
          return;
        }
      }

      // Execute with Shift+Enter or Cmd+Enter / Ctrl+Enter
      if (e.key === 'Enter' && (e.shiftKey || e.metaKey || e.ctrlKey)) {
        if (selectedNodeIds.size > 0) {
          e.preventDefault();
          handleExecute();
          return;
        }
      }

      // Duplicate selected with Cmd+D / Ctrl+D
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
        selected.forEach(node => handleDuplicateNode(node));
      }

      // Cut with Cmd+X / Ctrl+X
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x') {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        e.preventDefault();
        handleCut();
      }

      // Copy with Cmd+C / Ctrl+C
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        handleCopy();
      }

      // Paste with Cmd+V / Ctrl+V
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        // Native paste event handled by window.addEventListener('paste', handlePaste)
      }

      // Delete with Delete or Backspace
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        if (selectedNodeIds.size > 0) {
          handleDeleteNodes(Array.from(selectedNodeIds));
        }
      }

      // Fit to View (F key or Shift+1)
      if (
        (e.shiftKey && e.key === '!') ||
        (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey)
      ) {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        e.preventDefault();
        fitToView();
      }

      // Zoom in / out / reset via Cmd/Ctrl + '+', '-', '0' (preventing browser UI zoom)
      if ((e.metaKey || e.ctrlKey) && !isInputActive) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          const newZoom = Math.min(5, viewRef.current.zoom * 1.2);
          const newView = { ...viewRef.current, zoom: newZoom };
          viewRef.current = newView;
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          const newZoom = Math.max(0.1, viewRef.current.zoom / 1.2);
          const newView = { ...viewRef.current, zoom: newZoom };
          viewRef.current = newView;
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
        } else if (e.key === '0') {
          e.preventDefault();
          const newView = { ...viewRef.current, zoom: 1 };
          viewRef.current = newView;
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardIdRef.current]: newView }));
        }
      }

      // Select All (Cmd+A / Ctrl+A)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        e.preventDefault();
        setSelectedNodeIds(new Set(currentBoardNodes.map(n => n.id)));
      }

      // Escape to Close Modals / Context Menu / Deselect All & Cancel Cut
      if (e.key === 'Escape') {
        if (contextMenu.isOpen) {
          setContextMenu(prev => ({ ...prev, isOpen: false }));
          return;
        }
        setSelectedNodeIds(new Set());
        setCutNodeIds(new Set());
        clearInternalCutState();
        setClipboardMeta(prev => (prev ? { ...prev, isCut: false } : null));
      }

      // Auto Arrange (Alt+G)
      if (e.altKey && e.key.toLowerCase() === 'g') {
        if (document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT') return;
        e.preventDefault();
        const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
        if (selected.length > 1) {
          autoArrangeNodes(selected, 'grid', updateMultipleNodes);
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        isSpacePressedRef.current = false;
        setIsSpacePressed(false);
        if (!dragInfoRef.current || dragInfoRef.current.type !== 'pan') {
          setIsPanning(false);
        }
      }
    };

    const handleBlur = () => {
      isSpacePressedRef.current = false;
      setIsSpacePressed(false);
      setIsPanning(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [handleUndo, handleRedo, handleExecute, handleDuplicateNode, handleCut, handleCopy, handleDeleteNodes, fitToView, selectedNodeIds, currentBoardNodes, updateMultipleNodes, isModelModalOpen, isProjectModalOpen, isAuthModalOpen, isRescueModalOpen, isPasswordModalOpen, handleToggleLockSession, infoModalNode, orphanAssetModal]);

  useEffect(() => {
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handlePaste]);

  const handleCreateProject = async (name: string) => {
    const token = getAccessToken();
    if (!token) {
      throw new Error('請先登入 Google 帳號以在 Drive 建立專案');
    }
    const created = await createProject(token, name);
    setProjects(prev => [created, ...prev]);
    setCurrentProject(created);
  };

  const handleSelectProject = useCallback((p: ProjectMetadata) => {
    if (currentProject?.id === p.id) return;
    setCurrentProject(p);
  }, [currentProject?.id]);

  const handleRenameProject = useCallback(async (p: ProjectMetadata, name: string) => {
    const token = getAccessToken();
    if (!token) return;
    try {
      await renameProject(token, p.folderId, name, p.spreadsheetId);
    } catch (err: any) {
      showToast(t('nav.renameFailed', locale).replace('{error}', err?.message || String(err)));
      return;
    }
    const updatedAt = new Date().toISOString();
    setProjects(prev => prev.map(item => (item.id === p.id ? { ...item, name, updatedAt } : item)));
    setCurrentProject(prev => (prev?.id === p.id ? { ...prev, name, updatedAt } : prev));
  }, [locale, showToast]);

  // Trashes the Drive folder; if the active project goes, fall through to the next one
  // (or let loadProjects recreate the default when nothing is left).
  const handleDeleteProject = useCallback(async (p: ProjectMetadata) => {
    const token = getAccessToken();
    if (!token) return;
    try {
      await deleteProject(token, p.folderId);
    } catch (err: any) {
      showToast(t('nav.deleteFailed', locale).replace('{error}', err?.message || String(err)));
      return;
    }
    const remaining = projects.filter(item => item.id !== p.id);
    setProjects(remaining);
    if (currentProject?.id === p.id) {
      setCurrentProject(remaining[0] ?? null);
      if (remaining.length === 0) loadProjects();
    }
  }, [projects, currentProject?.id, locale, showToast, loadProjects]);

  const canvasFileInputRef = useRef<HTMLInputElement>(null);

  const handleNodeContextMenu = useCallback(
    (e: React.MouseEvent, nodeId: string) => {
      if (isSpacePressedRef.current) return;
      e.preventDefault();
      e.stopPropagation();

      if (!selectedNodeIdsRef.current.has(nodeId)) {
        setSelectedNodeIds(new Set([nodeId]));
      }

      setContextMenu({
        isOpen: true,
        position: { x: e.clientX, y: e.clientY },
        targetType: 'node',
        targetId: nodeId,
      });
    },
    []
  );

  const handleCanvasContextMenu = useCallback((e: React.MouseEvent) => {
    if (isSpacePressedRef.current) return;
    e.preventDefault();
    setContextMenu({
      isOpen: true,
      position: { x: e.clientX, y: e.clientY },
      targetType: 'canvas',
    });
  }, []);

  const handleAutoArrange = useCallback(
    (layout: 'grid' | 'horizontal' | 'vertical') => {
      const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
      if (selected.length === 0) return;
      autoArrangeNodes(selected, layout, updateMultipleNodes);
    },
    [currentBoardNodes, selectedNodeIds, updateMultipleNodes]
  );

  const handleResetAspect = useCallback(() => {
    const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
    if (selected.length === 0) return;
    resetNodesAspectRatio(selected, updateMultipleNodes);
  }, [currentBoardNodes, selectedNodeIds, updateMultipleNodes]);

  const handleApplyDefaultSize = useCallback(() => {
    const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
    if (selected.length === 0) return;
    applyOptimalSizeToNodes(selected, updateMultipleNodes);
  }, [currentBoardNodes, selectedNodeIds, updateMultipleNodes]);

  const handleSaveAsDefaultSize = useCallback(() => {
    const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
    if (selected.length === 0) return;
    const firstNode = selected[0];
    setDefaultNodeSize({ width: firstNode.width, height: firstNode.height });
  }, [currentBoardNodes, selectedNodeIds]);

  const handleBringToFront = useCallback(() => {
    if (isCurrentBoardLockedRef.current) return;
    const idSet = new Set(selectedNodeIds);
    updateNodesAndSave(prevNodes => {
      const remaining = prevNodes.filter(n => !idSet.has(n.id));
      const moving = prevNodes.filter(n => idSet.has(n.id));
      return [...remaining, ...moving];
    });
  }, [selectedNodeIds, updateNodesAndSave]);

  const handleSendToBack = useCallback(() => {
    if (isCurrentBoardLockedRef.current) return;
    const idSet = new Set(selectedNodeIds);
    updateNodesAndSave(prevNodes => {
      const moving = prevNodes.filter(n => idSet.has(n.id));
      const remaining = prevNodes.filter(n => !idSet.has(n.id));
      return [...moving, ...remaining];
    });
  }, [selectedNodeIds, updateNodesAndSave]);

  const handleDuplicateSelected = useCallback(() => {
    if (selectedNodeIds.size === 0 || isCurrentBoardLockedRef.current) return;
    const toDuplicate = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
    const newNodes: CanvasNode[] = toDuplicate.map(node => {
      const newId = `${node.type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      return {
        ...node,
        id: newId,
        x: node.x + 30,
        y: node.y + 30,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    });
    updateNodesAndSave(prev => [...prev, ...newNodes]);
    setSelectedNodeIds(new Set(newNodes.map(n => n.id)));
  }, [selectedNodeIds, currentBoardNodes, updateNodesAndSave]);

  const handleSelectAll = useCallback(() => {
    if (isCurrentBoardLockedRef.current) return;
    setSelectedNodeIds(new Set(currentBoardNodes.map(n => n.id)));
  }, [currentBoardNodes]);

  // Download & Export Handlers
  const handleDownloadSingleNode = useCallback(
    async (node: CanvasNode) => {
      if (isCurrentBoardLockedRef.current) {
        showToast('機敏畫布鎖定中，無法下載', 'warning');
        return;
      }
      showToast(`正在準備下載 ${node.type === 'video' ? '影片' : node.type === 'image' ? '圖片' : '文字'}...`);
      try {
        const ok = await downloadSingleNode(node);
        if (ok) {
          showToast('檔案已開始下載');
        } else {
          showToast('無法下載：找不到檔案資源');
        }
      } catch (err) {
        console.error('Download single node error:', err);
        showToast('下載失敗，請稍後再試');
      }
    },
    [showToast]
  );

  const handleDownloadSelectedNodes = useCallback(async () => {
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，無法下載', 'warning');
      return;
    }
    const selected = currentBoardNodes.filter(n => selectedNodeIds.has(n.id));
    if (selected.length === 0) return;
    showToast(`正在準備批次下載 ${selected.length} 個物件...`);
    try {
      const { successCount, failCount } = await batchDownloadNodes(selected);
      if (failCount === 0) {
        showToast(`已完成下載 ${successCount} 個檔案`);
      } else {
        showToast(`下載完成：成功 ${successCount} 個，失敗 ${failCount} 個`);
      }
    } catch (err) {
      console.error('Batch download error:', err);
      showToast('批次下載發生錯誤');
    }
  }, [currentBoardNodes, selectedNodeIds, showToast]);

  const handleExportBoardImage = useCallback(async () => {
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，無法匯出', 'warning');
      return;
    }
    if (currentBoardNodes.length === 0) {
      showToast('目前畫布沒有物件，無法匯出');
      return;
    }
    showToast('正在產生畫布完整圖片 (PNG)...');
    try {
      const currentBoard = boards.find(b => b.id === currentBoardId);
      const boardName = currentBoard?.name || 'Canvas';
      const ok = await exportBoardToPng(currentBoardNodes, boardName, {
        projectName: currentProject?.name,
      });
      if (ok) {
        showToast('畫布完整圖片已成功匯出並下載！');
      } else {
        showToast('畫布圖片匯出失敗');
      }
    } catch (err) {
      console.error('Export board image error:', err);
      showToast('匯出畫布圖片時發生錯誤');
    }
  }, [currentBoardNodes, boards, currentBoardId, currentProject?.name, showToast]);

  const handleDownloadAllBoardImages = useCallback(async () => {
    if (isCurrentBoardLockedRef.current) {
      showToast('機敏畫布鎖定中，無法下載', 'warning');
      return;
    }
    const media = currentBoardNodes.filter(n => n.type === 'image' || n.type === 'video');
    if (media.length === 0) {
      showToast('目前畫布沒有媒體檔案可供下載');
      return;
    }
    showToast(`開始下載畫布中的 ${media.length} 個媒體檔案...`);
    try {
      const { successCount, failCount } = await batchDownloadNodes(media);
      if (failCount === 0) {
        showToast(`已成功下載 ${media.length} 個媒體檔案`);
      } else {
        showToast(`下載完成：成功 ${successCount} 個，失敗 ${failCount} 個`);
      }
    } catch (err) {
      console.error('Download all board media error:', err);
      showToast('下載媒體檔案時發生錯誤');
    }
  }, [currentBoardNodes, showToast]);

  // Async rescue work belongs to the exact unlocked board/session that started it.
  // A lock followed by an unlock must not revive results or dialogs from the old session.
  const captureRescueSession = useCallback(() => {
    const lockVersion = censoredLockVersionRef.current;
    const projectId = currentProjectRef.current?.id;
    const boardId = currentBoardIdRef.current;
    return () => !isRescueLockedRef.current && lockVersion === censoredLockVersionRef.current &&
      projectId === currentProjectRef.current?.id && boardId === currentBoardIdRef.current;
  }, []);

  // Scan for lost/unreferenced assets from Local IndexedDB and Google Drive
  const handleScanLostAssets = useCallback(
    async (silent: boolean = false) => {
      if (isRescueLockedRef.current) return;
      const isCurrent = captureRescueSession();
      const activeToken = (await getValidAccessToken()) || getAccessToken();
      if (!isCurrent()) return;
      const proj = currentProjectRef.current;
      setIsScanningRescue(true);

      try {
        // Before flagging unplaced Drive files, ensure our in-memory nodes aren't stale from another device's update
        const refreshedNodes = await refreshProjectFromRemoteIfNewer(activeToken || undefined, { silent: true });
        if (!isCurrent()) return;
        const nodesForScan = refreshedNodes || allNodesRef.current;

        const discovered = await scanForLostAssets(
          nodesForScan,
          activeToken,
          proj?.folderId,
          proj?.spreadsheetId,
          proj?.assetsFolderId
        );
        if (!isCurrent()) return;
        setRescuableAssets(discovered);

        if (!silent) {
          setIsRescueModalOpen(true);
          if (discovered.length === 0) {
            showToast('未發現任何遺失或未使用的圖片資源');
          }
        }
      } catch (err: any) {
        console.warn('Scan lost assets failed:', err);
        if (!silent && isCurrent()) {
          showToast('掃描遺失資源時發生錯誤');
        }
      } finally {
        setIsScanningRescue(false);
      }
    },
    [showToast, captureRescueSession, refreshProjectFromRemoteIfNewer]
  );

  // Restore selected rescued assets onto canvas
  const handleRestoreRescuedAssets = useCallback(
    async (selectedAssets: RescuableAsset[]) => {
      if (selectedAssets.length === 0 || isRescueLockedRef.current) return;
      const isCurrent = captureRescueSession();
      const activeToken = (await getValidAccessToken()) || getAccessToken();
      if (!isCurrent()) return;
      const proj = currentProjectRef.current;
      const boardId = currentBoardIdRef.current;

      const canvasCenter = getCanvasCoords(window.innerWidth / 2, window.innerHeight / 2);

      const { restoredNodes } = await restoreAssetsToCanvas(
        selectedAssets,
        currentBoardNodes,
        boardId,
        canvasCenter,
        activeToken,
        proj?.folderId,
        proj?.assetsFolderId
      );

      if (!isCurrent()) return;
      if (restoredNodes.length > 0) {
        updateNodesAndSave(prev => [...prev, ...restoredNodes]);
        setSelectedNodeIds(new Set(restoredNodes.map(n => n.id)));
        const restoredSourceIds = new Set(selectedAssets.map(a => a.id));
        setRescuableAssets(prev => prev.filter(a => !restoredSourceIds.has(a.id)));
        setIsRescueModalOpen(false);
        showToast(`已成功救回 ${restoredNodes.length} 個圖片節點至畫布！`);
      }
    },
    [currentBoardNodes, getCanvasCoords, updateNodesAndSave, showToast, captureRescueSession]
  );

  const handleDiscardRescuedAssets = useCallback(async (selectedAssets: RescuableAsset[]) => {
    if (isRescueLockedRef.current) throw new Error('畫布已鎖定，請先解鎖。');
    const isCurrent = captureRescueSession();
    const projectId = currentProjectRef.current?.id;
    const activeToken = selectedAssets.some(asset => asset.source === 'drive')
      ? (await getValidAccessToken()) || getAccessToken()
      : null;
    if (!isCurrent()) throw new Error('畫布已鎖定或切換，請重新開啟救援視窗。');
    const result = await discardRescuableAssets(selectedAssets, activeToken, allNodesRef.current);
    // A project switch must not remove rows from a different project's rescue list.
    if (isCurrent() && currentProjectRef.current?.id === projectId) {
      const discardedIds = new Set(result.discardedIds);
      setRescuableAssets(previous => previous.filter(asset => !discardedIds.has(asset.id)));
      if (result.discardedIds.length > 0) showToast(`已捨棄 ${result.discardedIds.length} 個圖片資源並清除本機快取`);
    }
    return result;
  }, [showToast, captureRescueSession]);

  // Proactive lost asset check (scan only, non-destructive)
  useEffect(() => {
    if (isRescueLocked || isLoadingProjectData || !currentProject?.id || !user || user.isExpired || projectDataError) return;
    const timer = setTimeout(async () => {
      handleScanLostAssets(true);
    }, 2000);
    return () => clearTimeout(timer);
  }, [currentProject?.id, isLoadingProjectData, isRescueLocked, user?.isExpired, projectDataError, handleScanLostAssets]);

  return (
    <div className="w-screen h-dvh relative select-none overflow-hidden bg-gray-950 font-sans text-gray-100">
      {/* Top Navigation Bar */}
      <TopNavigation
        projects={projects}
        currentProject={currentProject}
        onSelectProject={handleSelectProject}
        onRenameProject={handleRenameProject}
        onDeleteProject={handleDeleteProject}
        onOpenProjectModal={() => setIsProjectModalOpen(true)}
        onOpenModelModal={() => setIsModelModalOpen(true)}
        onOpenAuthModal={() => setIsAuthModalOpen(true)}
        selectedModelId={selectedModelId}
        activeModality={activeModality}
        onSelectModality={handleSelectModality}
        locale={locale}
        onToggleLocale={toggleLocale}
        user={user}
        syncStatus={syncStatus}
        lastSavedAt={lastSavedAt}
        isProjectLoading={isProjectBusy}
        isSyncingAssets={isSyncingAssets}
        onSyncAssetsToDrive={handleSyncAssetsToDrive}
        unuploadedAssetCount={unuploadedAssetCount}
        onOpenRescueModal={isRescueLocked ? undefined : () => handleScanLostAssets(false)}
        rescuableAssetCount={isRescueLocked ? 0 : rescuableAssets.length}
        projectPassword={projectPassword}
        onOpenPasswordModal={() => setIsPasswordModalOpen(true)}
        isCurrentBoardLocked={isCurrentBoardLocked}
      />

      {/* Unified Sub-Header Toolbar (Consolidated Canvas & Selection Bar) */}
      <UnifiedSubToolbar
        isLocked={isCurrentBoardLocked}
        isLoading={isProjectBusy}
        canUndo={!isCurrentBoardLocked && historyCounts.undo > 0}
        canRedo={!isCurrentBoardLocked && historyCounts.redo > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onAddTextNode={() => {
          if (isProjectBusy || isCurrentBoardLocked) return;
          const coords = getCanvasCoords(window.innerWidth / 2, window.innerHeight / 2);
          addNode({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            type: 'text',
            x: coords.x,
            y: coords.y,
            width: 220,
            height: 70,
            rotation: 0,
            boardId: currentBoardId,
            content: '輸入文字提示詞...',
            createdAt: Date.now(),
          });
        }}
        onUploadImage={file => {
          if (isCurrentBoardLocked) return;
          handleUploadImageFile(file);
        }}
        onResetZoom={fitToView}
        onZoomIn={() => {
          if (isProjectBusy) return;
          const newView = { ...view, zoom: Math.min(5, view.zoom * 1.2) };
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardId]: newView }));
        }}
        onZoomOut={() => {
          if (isProjectBusy) return;
          const newView = { ...view, zoom: Math.max(0.1, view.zoom / 1.2) };
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardId]: newView }));
        }}
        onClearCanvas={() => {
          if (isProjectBusy || isCurrentBoardLocked) return;
          if (currentBoardNodes.length === 0) {
            showToast('目前畫布已無任何節點');
            return;
          }
          confirmClearCanvas();
        }}
        onExportBoardImage={isCurrentBoardLocked ? undefined : handleExportBoardImage}
        onDownloadAllImages={isCurrentBoardLocked ? undefined : handleDownloadAllBoardImages}
        selectedNodes={currentBoardNodes.filter(n => selectedNodeIds.has(n.id))}
        onAutoArrange={handleAutoArrange}
        onAlign={handleAlignNodes}
        onDistribute={handleDistributeNodes}
        onResetAspect={handleResetAspect}
        onApplyDefaultSize={handleApplyDefaultSize}
        onSaveAsDefaultSize={handleSaveAsDefaultSize}
        onCut={handleCut}
        onCopyToClipboard={handleCopy}
        onDuplicate={handleDuplicateSelected}
        onDeleteSelected={() => handleDeleteNodes(Array.from(selectedNodeIds))}
        onDeselectAll={() => setSelectedNodeIds(new Set())}
        onDownloadSelected={handleDownloadSelectedNodes}
        onRetrySelectedErrors={handleRetrySelectedErrorNodes}
        touchCanvasMode={touchCanvasMode}
        onToggleTouchCanvasMode={() => setTouchCanvasMode(prev => (prev === 'pan' ? 'select' : 'pan'))}
        hasMediaNodes={currentBoardNodes.some(n => (n.type === 'image' || n.type === 'video') && n.status !== 'generating' && n.status !== 'error')}
        onOpenMediaViewer={() => {
          if (isCurrentBoardLocked) return;
          const selectedMedia = currentBoardNodes.find(
            n => selectedNodeIds.has(n.id) && (n.type === 'image' || n.type === 'video') && n.status !== 'generating' && n.status !== 'error'
          );
          setMediaViewerTargetId(selectedMedia ? selectedMedia.id : null);
        }}
        locale={locale}
      />

      {/* Infinite Canvas with Drag-and-Drop Image File Support (isolated stacking context) */}
      <div
        className={`w-full h-full relative z-[var(--z-canvas)] overflow-hidden select-none ${
          isPanning
            ? 'cursor-grabbing canvas-is-panning'
            : isSpacePressed
            ? 'cursor-grab canvas-space-pan'
            : ''
        }`}
        ref={canvasRef}
        onPointerDownCapture={handleCanvasPointerDownCapture}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleCanvasDoubleClick}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onContextMenu={handleCanvasContextMenu}
      >
        {/* Canvas Background Grid */}
        <div className="absolute inset-0 bg-gray-950 bg-[linear-gradient(to_right,#37415125_1px,transparent_1px),linear-gradient(to_bottom,#37415125_1px,transparent_1px)] bg-[size:20px_20px]" />

        {/* Project Switching / Loading Overlay */}
        {isLoadingProjectData && currentProject && (
          <div
            data-canvas-overlay="true"
            onPointerDown={e => e.stopPropagation()}
            onPointerUp={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            onContextMenu={e => e.stopPropagation()}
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
            data-canvas-overlay="true"
            onPointerDown={e => e.stopPropagation()}
            onPointerUp={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            onContextMenu={e => e.stopPropagation()}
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
                <h3 className="text-lg font-bold text-white mt-1">
                  正在讀取專案列表
                </h3>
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
        {projectDataError && !isLoadingProjectData && (() => {
          const isAuthErr = Boolean(
            user?.isExpired ||
            /401|UNAUTHENTICATED|invalid authentication credentials|Invalid Credentials|OAuth 2|AUTH_EXPIRED/i.test(projectDataError)
          );
          return (
            <div
              data-canvas-overlay="true"
              onPointerDown={e => e.stopPropagation()}
              onPointerUp={e => e.stopPropagation()}
              onDoubleClick={e => e.stopPropagation()}
              onContextMenu={e => e.stopPropagation()}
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
                    {isAuthErr
                      ? (user?.email || '請重新連線 Google 帳號')
                      : '網路異常或無法存取專案，請重試'}
                  </p>
                </div>

                <div className="flex flex-col items-center justify-center gap-2 w-full mt-1">
                  {isAuthErr ? (
                    <>
                      <button
                        onClick={handleReconnectFromCanvas}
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
                          onClick={handleRedirectReconnect}
                          className="flex-1 px-3 py-2 rounded-xl bg-gray-800/80 hover:bg-gray-800 text-gray-300 text-xs font-medium border border-gray-700/80 transition-colors cursor-pointer"
                        >
                          跳轉登入
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsAuthModalOpen(true)}
                          className="flex-1 px-3 py-2 rounded-xl bg-gray-800/80 hover:bg-gray-800 text-gray-300 text-xs font-medium border border-gray-700/80 transition-colors cursor-pointer"
                        >
                          帳號設定
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      onClick={handleRetryLoadProject}
                      className="w-full px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-lg shadow-blue-600/25 flex items-center justify-center gap-2 transition-colors active:scale-95 cursor-pointer"
                    >
                      <RotateCw className="w-4 h-4" />
                      <span>重新載入</span>
                    </button>
                  )}

                  {projects.length > 1 && (
                    <button
                      onClick={() => setIsProjectModalOpen(true)}
                      className="w-full px-4 py-2 rounded-xl bg-gray-800/80 hover:bg-gray-800 text-gray-300 text-xs font-medium border border-gray-700/80 transition-colors cursor-pointer"
                    >
                      切換其他專案
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })()}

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

        {/* Nodes Layer (Viewport-culled automatically for large boards) */}
        <div
          data-testid="canvas-nodes-layer"
          className={`absolute top-0 left-0 ${
            isCurrentBoardLocked ? 'pointer-events-none select-none' : (isSpacePressed ? 'pointer-events-none' : '')
          }`}
          style={{
            transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`,
            transformOrigin: '0 0',
            willChange: 'transform',
            filter: isCurrentBoardLocked
              ? `blur(${Math.max(64, Math.round(56 / Math.max(0.08, view.zoom)))}px) saturate(0.15) brightness(0.6)`
              : undefined,
          }}
        >
          {filterVisibleCanvasNodes(
            currentBoardNodes,
            view,
            typeof window !== 'undefined' ? window.innerWidth : 1440,
            typeof window !== 'undefined' ? window.innerHeight : 900,
            selectedNodeIds
          ).map(node => (
            <NodeRenderer
              key={node.id}
              node={node}
              zoom={view.zoom}
              isSelected={selectedNodeIds.has(node.id)}
              isCut={cutNodeIds.has(node.id)}
              isMultiSelecting={selectedNodeIds.size > 1}
              isSpacePressed={isSpacePressed}
              isLocked={isCurrentBoardLocked}
              onNodeUpdate={updateNode}
              onSelect={handleSelectNode}
              onDragStart={handleNodeDragStart}
              onDuplicateNode={handleDuplicateNode}
              onDeleteNode={handleDeleteNode}
              onDownloadNode={handleDownloadSingleNode}
              onCopyNode={node => { void handleCopy([node.id]); }}
              onRetryNode={handleRetryNode}
              onShowInfo={setInfoModalNode}
              onOpenMediaViewer={target => setMediaViewerTargetId(target.id)}
              isDeleting={deletingNodeIds.has(node.id)}
              onContextMenu={handleNodeContextMenu}
            />
          ))}
        </div>

        {/* Screen-Space Censored Frosted Glass Overlay */}
        {isCurrentBoardLocked && (
          <div
            data-testid="censored-frosted-overlay"
            className="absolute inset-0 z-10 pointer-events-none backdrop-blur-[40px] bg-gray-950/60"
            style={{
              backdropFilter: 'blur(40px) saturate(30%) brightness(70%)',
              WebkitBackdropFilter: 'blur(40px) saturate(30%) brightness(70%)',
            }}
          />
        )}

        {/* Marquee Selection Rectangle Overlay */}
        {marqueeBox && (
          <div
            className="absolute pointer-events-none z-30 bg-blue-500/15 border border-blue-400/80 rounded-md shadow-sm"
            style={{
              left: `${Math.min(marqueeBox.startX, marqueeBox.curX)}px`,
              top: `${Math.min(marqueeBox.startY, marqueeBox.curY)}px`,
              width: `${Math.abs(marqueeBox.curX - marqueeBox.startX)}px`,
              height: `${Math.abs(marqueeBox.curY - marqueeBox.startY)}px`,
            }}
          />
        )}

        {/* Censored Locked Canvas Indicator (Click to Unlock) */}
        {isCurrentBoardLocked && (
          <CensoredLockedIndicator
            boardName={currentBoard?.name}
            onOpenUnlockModal={() => setIsUnlockModalOpen(true)}
          />
        )}
      </div>

      <CanvasOverlayStack>
        {/* Floating Canvas Top Model Selector */}
        <div className="pointer-events-auto select-none">
          <button
            onClick={() => setIsModelModalOpen(true)}
            className="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-2xl bg-gray-900/90 hover:bg-gray-850 border border-gray-700/80 hover:border-gray-600 text-gray-200 hover:text-white shadow-xl backdrop-blur-xl text-xs font-medium transition-all group active:scale-95 cursor-pointer"
            title={currentModel.description || currentModel.name}
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-400 group-hover:scale-110 transition-transform shrink-0" />
            <span className="font-semibold text-white tracking-wide truncate max-w-[135px] sm:max-w-[240px]">
              {currentModel.name}
            </span>
            <span className="text-[10px] font-mono text-gray-400 px-1.5 py-0.5 rounded bg-gray-800/80 border border-gray-700/50 shrink-0">
              {currentModel.provider === 'atlascloud' ? 'Atlas' : 'Gemini'}
            </span>
            <ChevronDown className="w-3 h-3 text-gray-400 group-hover:text-gray-200 transition-colors shrink-0" />
          </button>
        </div>

        <CanvasNotices
          isLocked={isCurrentBoardLocked}
          deletingCount={deletingNodeIds.size}
          error={error}
          toast={toast}
          rescueCount={!isRescueLocked && !isProjectBusy && !isRescueModalOpen && !isRescueBannerDismissed ? rescuableAssets.length : 0}
          isBoardEmpty={currentBoardNodes.length === 0}
          hasAppUpdate={Boolean(pendingAppUpdateBuildId)}
          onApplyAppUpdate={() => { void performManualAppUpdate(); }}
          onDismissError={() => setError(null)}
          onRescue={() => { if (!isRescueLockedRef.current) setIsRescueModalOpen(true); }}
          onDismissRescue={() => setIsRescueBannerDismissed(true)}
        />
      </CanvasOverlayStack>

      {/* Unified Bottom Dock: Portrait mobile stacks Generate above full-width BoardTabs; sm+ places them side-by-side */}
      <div
        className={`fixed bottom-0 left-0 z-[var(--z-hud)] flex flex-col-reverse sm:flex-row sm:items-end sm:justify-between gap-2 sm:gap-3 px-2.5 sm:px-6 pt-1 pb-[calc(0.625rem+var(--safe-area-bottom))] sm:pb-6 pointer-events-none transition-all duration-300 ${
          isInspectorOpen ? 'right-0 md:right-[384px]' : 'right-0'
        } ${marqueeBox ? 'select-none' : ''}`}
      >
        <div
          className={`w-full sm:w-auto min-w-0 sm:flex-1 flex items-center ${
            marqueeBox ? 'pointer-events-none select-none' : 'pointer-events-auto'
          }`}
        >
          <BoardTabs
            embedded
            boards={boards}
            activeBoardId={currentBoardId}
            onSelectBoard={handleSelectBoard}
            onAddBoard={handleAddBoard}
            onRenameBoard={handleRenameBoard}
            onDeleteBoard={handleDeleteBoard}
            onToggleCensoredBoard={handleToggleCensoredBoard}
            isCensoredUnlocked={isCensoredUnlocked}
            onToggleLockSession={handleToggleLockSession}
            allNodes={allNodes}
            disabled={isProjectBusy}
            locale={locale}
          />
        </div>

        {/* Floating Bottom Right Action Bar */}
        {!isCurrentBoardLocked && (
          <div
            className={`self-end sm:self-auto shrink-0 flex items-center gap-3 ${
              marqueeBox ? 'pointer-events-none select-none' : 'pointer-events-auto'
            }`}
            onPointerDown={e => e.stopPropagation()}
          >
            {/* Primary Generate Floating CTA */}
            <button
              onClick={handleExecute}
              disabled={isProjectBusy || selectedNodeIds.size === 0}
              className={`px-3.5 sm:px-5 py-2.5 sm:py-3 text-white font-medium rounded-2xl shadow-2xl transition-all duration-200 flex items-center gap-1.5 sm:gap-2 text-xs whitespace-nowrap select-none ${
                selectedNodeIds.size > 0
                  ? 'bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 shadow-blue-600/30 border border-blue-400/30 active:scale-95 cursor-pointer'
                  : 'bg-gray-900/80 border border-gray-800 text-gray-500 cursor-not-allowed opacity-60'
              }`}
              title={
                selectedNodeIds.size === 0
                  ? '選取畫布上的節點後即可進行 AI 生成 (Shift+Enter)'
                  : '以 Gemini 進行合成生成 (Shift+Enter)'
              }
              aria-label="Generate from selected nodes"
            >
              <Sparkles className={`w-4 h-4 shrink-0 ${selectedNodeIds.size > 0 ? 'text-amber-300' : 'text-gray-500'}`} />
              <span>
                {selectedNodeIds.size === 0
                  ? '生成'
                  : `生成 (${selectedNodeIds.size})`}
              </span>
              {activeJobCount > 0 && (
                <span className="flex items-center gap-1 ml-0.5 sm:ml-1 px-1.5 sm:px-2 py-0.5 rounded-full bg-blue-500/25 text-blue-200 text-[10px] font-mono border border-blue-400/30 shadow-sm animate-pulse">
                  <Loader2 className="w-3 h-3 animate-spin text-blue-300" />
                  <span className="hidden sm:inline">{activeJobCount} 處理中</span>
                  <span className="sm:hidden">{activeJobCount}</span>
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Orphan-asset step of node deletion: cancel keeps everything, or remove nodes with / without trashing files */}
      {orphanAssetModal && (
        <AssetDeletionDialog
          isOpen
          files={orphanAssetModal.orphanFiles}
          busy={orphanAssetModal.deletingIndex !== null}
          busyLabel={t('asset.trashing', locale)
            .replace('{current}', String((orphanAssetModal.deletingIndex ?? 0) + 1))
            .replace('{total}', String(orphanAssetModal.orphanFiles.length))}
          onChoose={key => orphanAssetModal.onChoose(key)}
        />
      )}

      {/* Context Menu (Right Click / Touch Long-Press) */}
      {!isCurrentBoardLocked && contextMenu.isOpen && (
        <Suspense fallback={null}>
          <ContextMenu
            isOpen
            position={contextMenu.position}
            targetType={contextMenu.targetType}
            selectedNodes={currentBoardNodes.filter(n => selectedNodeIds.has(n.id))}
            onClose={() => setContextMenu(prev => ({ ...prev, isOpen: false }))}
            canUndo={historyCounts.undo > 0}
            canRedo={historyCounts.redo > 0}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onAutoArrange={handleAutoArrange}
            onAlign={handleAlignNodes}
            onDistribute={handleDistributeNodes}
            onResetAspect={handleResetAspect}
            onApplyDefaultSize={handleApplyDefaultSize}
            onSaveAsDefaultSize={handleSaveAsDefaultSize}
            onCut={() => {
              const ids = selectedNodeIds.size > 0
                ? Array.from(selectedNodeIds)
                : contextMenu.targetId
                ? [contextMenu.targetId]
                : [];
              handleCut(ids);
            }}
            onCopyToClipboard={() => {
              const ids = selectedNodeIds.size > 0
                ? Array.from(selectedNodeIds)
                : contextMenu.targetId
                ? [contextMenu.targetId]
                : [];
              handleCopy(ids);
            }}
            onDuplicate={handleDuplicateSelected}
            onDelete={() => handleDeleteNodes(Array.from(selectedNodeIds))}
            onBringToFront={handleBringToFront}
            onSendToBack={handleSendToBack}
            onGenerate={handleExecute}
            onPaste={handlePasteFromContextMenu}
            onAddText={() => {
              const coords = getCanvasCoords(contextMenu.position.x, contextMenu.position.y);
              addNode({
                id: Date.now().toString(),
                type: 'text',
                x: coords.x,
                y: coords.y,
                width: 220,
                height: 70,
                rotation: 0,
                boardId: currentBoardId,
                content: '點此輸入提示詞或文字...',
                createdAt: Date.now(),
              });
            }}
            onUploadImage={() => canvasFileInputRef.current?.click()}
            onSelectAll={handleSelectAll}
            onFitToScreen={fitToView}
            onClearCanvas={() => {
              if (isProjectBusy) return;
              if (currentBoardNodes.length === 0) {
                showToast('目前畫布已無任何節點');
                return;
              }
              confirmClearCanvas();
            }}
            onDownloadNode={handleDownloadSelectedNodes}
            onExportBoardImage={handleExportBoardImage}
            onDownloadAllBoardImages={handleDownloadAllBoardImages}
            onRescueAssets={() => handleScanLostAssets(false)}
            onRetryNode={handleRetrySelectedErrorNodes}
            onToggleInspector={handleToggleInspector}
            locale={locale}
            onShowInfo={() => {
              const targetId = contextMenu.targetId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
              if (targetId) {
                const found = allNodesRef.current.find(n => n.id === targetId);
                if (found) setInfoModalNode(found);
              }
            }}
          />
        </Suspense>
      )}

      {/* Canvas Minimap */}
      <Minimap
        nodes={isCurrentBoardLocked ? [] : currentBoardNodes}
        selectedNodeIds={selectedNodeIds}
        viewport={view}
        onPanTo={handlePanTo}
        onResetZoom={fitToView}
        onZoomIn={() => {
          if (isProjectBusy) return;
          const newView = { ...view, zoom: Math.min(5, view.zoom * 1.2) };
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardId]: newView }));
        }}
        onZoomOut={() => {
          if (isProjectBusy) return;
          const newView = { ...view, zoom: Math.max(0.1, view.zoom / 1.2) };
          setView(newView);
          setViewports(prev => ({ ...prev, [currentBoardId]: newView }));
        }}
        className={`transition-all duration-300 ${isInspectorOpen ? 'right-2.5 md:right-[396px]' : 'right-2.5 sm:right-4'}`}
      />

      {/* Hidden File Input for Canvas Context Menu */}
      <input
        ref={canvasFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) {
            const coords = getCanvasCoords(
              contextMenu.position.x || window.innerWidth / 2,
              contextMenu.position.y || window.innerHeight / 2
            );
            handleUploadImageFile(file, coords);
          }
          e.target.value = '';
        }}
      />

      {/* Lazy-Loaded Modals & Side Panels */}
      <Suspense fallback={null}>
        {isModelModalOpen && (
          <ModelSelectorModal
            isOpen={isModelModalOpen}
            onClose={() => setIsModelModalOpen(false)}
            selectedModelId={selectedModelId}
            locale={locale}
            onSelectModel={id => {
              setSelectedModelId(id);
              setSelectedModels(prev => ({ ...prev, [currentBoardId]: id }));
              triggerAutoSave(allNodes, boards, viewports, { ...selectedModels, [currentBoardId]: id });
            }}
          />
        )}

        {isProjectModalOpen && (
          <ProjectModal
            isOpen={isProjectModalOpen}
            onClose={() => setIsProjectModalOpen(false)}
            projects={projects}
            currentProjectId={currentProject?.id}
            onSelectProject={handleSelectProject}
            onCreateProject={handleCreateProject}
            isLoading={isLoadingProjects}
          />
        )}

        {isAuthModalOpen && (
          <AuthSettingsModal
            isOpen={isAuthModalOpen}
            onClose={() => setIsAuthModalOpen(false)}
            user={user}
            onAuthChange={() => {
              setUser(getCurrentUser());
              if (getCurrentUser()) {
                loadProjects();
              }
            }}
            locale={locale}
            onToggleLocale={toggleLocale}
          />
        )}

        {/* Asset Rescue Modal */}
        {!isRescueLocked && isRescueModalOpen && (
          <ProtectedAssetRescueModal
            isLocked={isRescueLocked}
            isOpen={isRescueModalOpen}
            onClose={() => setIsRescueModalOpen(false)}
            assets={rescuableAssets}
            onRestore={handleRestoreRescuedAssets}
            isLoading={isScanningRescue}
            onRescan={() => handleScanLostAssets(false)}
            onDiscardAssets={handleDiscardRescuedAssets}
          />
        )}
      </Suspense>

      {/* Project Password Configuration Modal */}
      <PasswordManageModal
        isOpen={isPasswordModalOpen}
        onClose={() => setIsPasswordModalOpen(false)}
        currentPassword={projectPassword}
        onSavePassword={handleSetProjectPassword}
      />

      {/* Censored Canvas Password Unlock Modal */}
      <CensoredUnlockModal
        isOpen={isUnlockModalOpen}
        onClose={() => setIsUnlockModalOpen(false)}
        boardName={currentBoard?.name || '目前畫布'}
        projectPassword={projectPassword}
        onUnlock={handleUnlockCensored}
        onSetProjectPassword={handleSetProjectPassword}
        onSwitchToSafeBoard={() => {
          const safeBoard = boards.find(b => !b.isCensored);
          if (safeBoard) {
            handleSelectBoard(safeBoard.id);
          }
        }}
      />

      {/* Node Info & Metadata Inspection Modal */}
      <Suspense fallback={null}>
        {Boolean(infoModalNode) && (
          <NodeInfoModal
            isOpen={Boolean(infoModalNode)}
            node={infoModalNode ? allNodes.find(node => node.id === infoModalNode.id) || null : null}
            onClose={() => setInfoModalNode(null)}
            onRetryNode={nodeId => { void handleRetryNode(nodeId); }}
            onRetryVariantSync={(nodeId, variantId) => {
              if (isCurrentBoardLockedRef.current) return;
              if (!getAccessToken() || !currentProjectRef.current) { showToast('請先登入並選擇專案以同步圖片。', 'warning'); return; }
              updateNodesAndSave(previous => previous.map(node => node.id === nodeId && node.type === 'image'
                ? { ...node, variants: getImageVariants(node).map(variant => variant.id === variantId ? { ...variant, syncError: undefined } : variant) } : node));
            }}
            getVariantDeleteFiles={(nodeId, variantId) => getVariantOrphanFiles(allNodesRef.current, nodeId, variantId)}
            onDeleteVariant={async (nodeId, variantId, choice) => {
              if (isCurrentBoardLockedRef.current) throw new Error('畫布已鎖定，請解鎖後再試。');
              const projectId = currentProjectRef.current?.id;
              if (choice === 'trash') {
                await trashVariantFiles(allNodesRef.current, nodeId, variantId, (await getValidAccessToken()) || getAccessToken());
              }
              if (currentProjectRef.current?.id !== projectId || isCurrentBoardLockedRef.current) return;
              updateNodesAndSave(previous => previous.map(node => node.id === nodeId && node.type === 'image'
                ? { ...removeImageVariant(node, variantId), updatedAt: Date.now() } : node));
            }}
            onSelectVariant={(nodeId, variantId) => {
              if (isCurrentBoardLockedRef.current) return;
              updateNodesAndSave(previous => previous.map(node => node.id === nodeId && node.type === 'image'
                ? { ...selectImageVariant(node, variantId), updatedAt: Date.now() } : node));
            }}
            onSelectSources={sourceIds => {
              setSelectedNodeIds(new Set(sourceIds));
            }}
            onApplyNodeParams={nodeParams => {
              setModelParams(nodeParams);
              saveModelParams(selectedModelId, nodeParams);
              setIsInspectorOpen(true);
              setInspectorOpenState(true);
              showToast('已成功套用節點的生成參數至 Inspector！');
            }}
          />
        )}

        {/* Model Parameter Inspector Panel */}
        {isInspectorOpen && (
          <InspectorPanel
            isOpen={isInspectorOpen}
            onClose={() => {
              setIsInspectorOpen(false);
              setInspectorOpenState(false);
            }}
            selectedModelId={selectedModelId}
            onOpenModelModal={() => setIsModelModalOpen(true)}
            params={modelParams}
            onParamsChange={newParams => {
              setModelParams(newParams);
              saveModelParams(selectedModelId, newParams);
            }}
            selectedNodes={currentBoardNodes.filter(n => selectedNodeIds.has(n.id))}
            onGenerate={handleExecute}
            onApplyNodeParams={nodeParams => {
              setModelParams(nodeParams);
              saveModelParams(selectedModelId, nodeParams);
              showToast('已將節點參數成功套用至目前設定！');
            }}
            isGenerating={activeJobCount > 0}
            locale={locale}
          />
        )}
        {/* Full-Screen Pure Media Viewer (Instagram-style 2D feed) */}
        {mediaViewerTargetId !== undefined && !isCurrentBoardLocked && (
          <MediaViewerModal
            isOpen
            onClose={() => setMediaViewerTargetId(undefined)}
            nodes={currentBoardNodes}
            initialNodeId={mediaViewerTargetId}
            isLocked={isCurrentBoardLocked}
          />
        )}
      </Suspense>

      {/* Canvas Side Parameters Drawer Arrow Toggle Button */}
      <button
        onClick={handleToggleInspector}
        className={`fixed top-1/2 -translate-y-1/2 z-[var(--z-panel)] items-center justify-center w-6 h-12 rounded-l-xl bg-gray-900/90 hover:bg-gray-800 border border-r-0 border-gray-700/80 text-gray-400 hover:text-white shadow-2xl backdrop-blur-md transition-all duration-300 active:scale-95 cursor-pointer ${
          isInspectorOpen ? 'hidden md:flex md:right-96' : 'flex right-0'
        }`}
        title={isInspectorOpen ? '收合參數面板 (Inspector)' : '展開參數面板 (Inspector)'}
        aria-label="Toggle parameter inspector"
      >
        {isInspectorOpen ? (
          <ChevronRight className="w-4 h-4" />
        ) : (
          <ChevronLeft className="w-4 h-4" />
        )}
      </button>
    </div>
  );
};

export default App;
