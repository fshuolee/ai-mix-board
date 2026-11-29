import type { CanvasNode, ViewportState } from '../types';

const CULLING_NODE_THRESHOLD = 24;

/**
 * Filters canvas nodes to those intersecting the current viewport (plus generous overscan)
 * when a board has many nodes. Always retains selected, generating, or errored nodes so
 * interactive drags and active AI jobs are never unmounted.
 */
export function filterVisibleCanvasNodes(
  nodes: CanvasNode[],
  viewport: ViewportState,
  viewportWidth: number,
  viewportHeight: number,
  selectedNodeIds: Set<string>
): CanvasNode[] {
  if (nodes.length <= CULLING_NODE_THRESHOLD) {
    return nodes;
  }

  const safeZoom = Math.max(0.05, viewport.zoom);
  const overscanScreenPx = Math.max(360, Math.min(viewportWidth, viewportHeight) * 0.5);
  const overscanWorld = overscanScreenPx / safeZoom;

  const minX = -viewport.x / safeZoom - overscanWorld;
  const minY = -viewport.y / safeZoom - overscanWorld;
  const maxX = (viewportWidth - viewport.x) / safeZoom + overscanWorld;
  const maxY = (viewportHeight - viewport.y) / safeZoom + overscanWorld;

  return nodes.filter(node => {
    if (
      selectedNodeIds.has(node.id) ||
      node.status === 'generating' ||
      node.status === 'error'
    ) {
      return true;
    }
    return (
      node.x + node.width >= minX &&
      node.x <= maxX &&
      node.y + node.height >= minY &&
      node.y <= maxY
    );
  });
}
