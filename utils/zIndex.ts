/**
 * Single Source of Truth for UI z-index layering across AI Mix Board.
 *
 * Root Viewport Layers (mirrored as CSS custom properties in index.css):
 *   --z-canvas (0)          Infinite canvas stage (isolated stacking context)
 *   --z-hud (20)            CanvasOverlayStack (model selector, notices), Minimap, BottomDock
 *   --z-toolbar (30)        UnifiedSubToolbar & its dropdowns
 *   --z-header (35)         TopNavigation bar
 *   --z-panel-backdrop (38) Mobile side-panel backdrop
 *   --z-panel (40)          InspectorPanel, Inspector edge toggle, MultiSelectionBar
 *   --z-popover (50)        ProjectMenu, ContextMenu, BoardTabs switcher popover
 *   --z-modal (60)          Standard Modals & MediaViewerModal
 *   --z-dialog (70)         Critical ConfirmDialog / AssetDeletionDialog (always above modals)
 *
 * Canvas-Internal Node Layers (strictly scoped inside canvas-nodes-layer's stacking context):
 *   base (1) < hover (20) < multiSelected (50) < activeSelected (100)
 */

export const Z_LAYERS = {
  canvas: 'z-[var(--z-canvas)]',
  hud: 'z-[var(--z-hud)]',
  toolbar: 'z-[var(--z-toolbar)]',
  header: 'z-[var(--z-header)]',
  panelBackdrop: 'z-[var(--z-panel-backdrop)]',
  panel: 'z-[var(--z-panel)]',
  popover: 'z-[var(--z-popover)]',
  modal: 'z-[var(--z-modal)]',
  dialog: 'z-[var(--z-dialog)]',
} as const;

export const CANVAS_NODE_Z = {
  base: 1,
  hover: 20,
  multiSelected: 50,
  activeSelected: 100,
} as const;
