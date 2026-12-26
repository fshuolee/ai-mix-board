import { CanvasNode, ImageNode, VideoNode } from '../types';
import { getImage } from './dbService';

export const STORAGE_KEY_DEFAULT_NODE_SIZE = 'ai_mix_board_default_node_size';

export interface NodeSizeSetting {
  width: number;
  height: number;
}

// Optimal default size (width 360px, height 480px, perfectly suited for modern AI generation & illustrations)
export const DEFAULT_OPTIMAL_SIZE: NodeSizeSetting = {
  width: 360,
  height: 480,
};

/**
 * Get the user's preferred default node dimensions
 */
export function getDefaultNodeSize(): NodeSizeSetting {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DEFAULT_NODE_SIZE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.width && parsed.height) {
        return {
          width: Math.max(80, Math.min(1920, Math.round(Number(parsed.width)))),
          height: Math.max(80, Math.min(1920, Math.round(Number(parsed.height)))),
        };
      }
    }
  } catch {}
  return DEFAULT_OPTIMAL_SIZE;
}

/**
 * Save user's preferred default node dimensions
 */
export function setDefaultNodeSize(size: NodeSizeSetting): void {
  try {
    localStorage.setItem(
      STORAGE_KEY_DEFAULT_NODE_SIZE,
      JSON.stringify({
        width: Math.round(size.width),
        height: Math.round(size.height),
      })
    );
  } catch {}
}

/**
 * Inspect natural image dimensions from DOM or Blob cache
 */
export async function getNaturalImageDimensions(
  node: ImageNode
): Promise<{ width: number; height: number } | null> {
  // 1. Check DOM image element if already loaded
  const imgEl = document.querySelector(`[data-node-id="${node.id}"] img`) as HTMLImageElement | null;
  if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    return { width: imgEl.naturalWidth, height: imgEl.naturalHeight };
  }

  // 2. Otherwise load blob from IndexedDB cache
  const fileId = node.driveFileId || node.content || node.id;
  try {
    const blob = await getImage(fileId);
    if (blob) {
      return new Promise(resolve => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(url);
          resolve({ width: img.naturalWidth, height: img.naturalHeight });
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          resolve(null);
        };
        img.src = url;
      });
    }
  } catch {}

  return null;
}

/**
 * Inspect natural video dimensions from DOM <video> element or IndexedDB Blob cache
 */
export async function getNaturalVideoDimensions(
  node: VideoNode
): Promise<{ width: number; height: number } | null> {
  // 1. Check DOM video element if already loaded
  const videoEl = document.querySelector(`[data-node-id="${node.id}"] video`) as HTMLVideoElement | null;
  if (videoEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    return { width: videoEl.videoWidth, height: videoEl.videoHeight };
  }

  // 2. Otherwise inspect metadata from IndexedDB blob cache
  const fileId = node.driveFileId || node.content || node.id;
  try {
    const blob = await getImage(fileId);
    if (blob) {
      return new Promise(resolve => {
        const url = URL.createObjectURL(blob);
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.muted = true;
        const finish = (dims: { width: number; height: number } | null) => {
          video.onloadedmetadata = null;
          video.onerror = null;
          URL.revokeObjectURL(url);
          resolve(dims);
        };
        video.onloadedmetadata = () => {
          finish(
            video.videoWidth > 0 && video.videoHeight > 0
              ? { width: video.videoWidth, height: video.videoHeight }
              : null
          );
        };
        video.onerror = () => finish(null);
        video.src = url;
      });
    }
  } catch {}

  return null;
}

/**
 * Reset selected image/video nodes to their original natural aspect ratio
 */
export async function resetNodesAspectRatio(
  nodes: CanvasNode[],
  onUpdateNodes: (updates: { id: string; updates: Partial<CanvasNode> }[]) => void
): Promise<number> {
  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  for (const node of nodes) {
    if (node.type === 'image' || node.type === 'video') {
      const natural =
        node.type === 'image'
          ? await getNaturalImageDimensions(node as ImageNode)
          : await getNaturalVideoDimensions(node as VideoNode);
      if (natural && natural.width > 0 && natural.height > 0) {
        // Keep current width, recalculate height preserving native ratio
        const targetHeight = Math.max(50, Math.round((node.width / natural.width) * natural.height));
        if (targetHeight !== node.height) {
          updates.push({
            id: node.id,
            updates: { height: targetHeight },
          });
        }
      }
    }
  }

  if (updates.length > 0) {
    onUpdateNodes(updates);
  }
  return updates.length;
}

/**
 * Proportionally fit dimensions within bounding box [maxWidth, maxHeight]
 * preserving the natural aspect ratio.
 */
export function fitDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxWidth: number,
  maxHeight: number,
  allowUpscale: boolean = true
): { width: number; height: number } {
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: Math.round(maxWidth), height: Math.round(maxHeight) };
  }
  let scale = Math.min(maxWidth / naturalWidth, maxHeight / naturalHeight);
  if (!allowUpscale && scale > 1) {
    scale = 1;
  }
  return {
    width: Math.max(50, Math.round(naturalWidth * scale)),
    height: Math.max(50, Math.round(naturalHeight * scale)),
  };
}

/**
 * Apply optimal default size to selected nodes, constraining both width and height
 */
export async function applyOptimalSizeToNodes(
  nodes: CanvasNode[],
  onUpdateNodes: (updates: { id: string; updates: Partial<CanvasNode> }[]) => void
): Promise<void> {
  const defaultSize = getDefaultNodeSize();
  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  for (const node of nodes) {
    if (node.type === 'image' || node.type === 'video') {
      const natural =
        node.type === 'image'
          ? await getNaturalImageDimensions(node as ImageNode)
          : await getNaturalVideoDimensions(node as VideoNode);
      if (natural && natural.width > 0 && natural.height > 0) {
        // Fit within both width and height bounds preserving aspect ratio
        const fitted = fitDimensions(natural.width, natural.height, defaultSize.width, defaultSize.height, true);
        updates.push({
          id: node.id,
          updates: { width: fitted.width, height: fitted.height },
        });
      } else {
        // Fallback using node's current aspect ratio
        const fitted = fitDimensions(node.width, node.height, defaultSize.width, defaultSize.height, true);
        updates.push({
          id: node.id,
          updates: { width: fitted.width, height: fitted.height },
        });
      }
    } else if (node.type === 'text') {
      // Text node standard size, bounded by defaultSize
      updates.push({
        id: node.id,
        updates: {
          width: Math.min(node.width, Math.max(180, defaultSize.width)),
          height: Math.max(60, Math.min(node.height, Math.round(defaultSize.height * 0.4))),
        },
      });
    }
  }

  if (updates.length > 0) {
    onUpdateNodes(updates);
  }
}

export type AutoArrangeLayout = 'lineage' | 'grid' | 'horizontal' | 'vertical';

export interface AutoArrangeOptions {
  /** Target aspect ratio (width / height) used to pick balanced grid columns. Defaults to viewport ratio or 1.5. */
  targetAspect?: number;
  /** Optional explicit anchor top-left; defaults to the bounding box top-left of the nodes. */
  anchor?: { x: number; y: number };
}

/**
 * Compute an adaptive gap scaled to the median short side of the arranged nodes.
 */
export function computeAdaptiveGap(nodes: CanvasNode[]): number {
  if (nodes.length === 0) return 24;
  const shortSides = nodes
    .map(n => Math.max(40, Math.min(n.width || 240, n.height || 240)))
    .sort((a, b) => a - b);
  const mid = Math.floor(shortSides.length / 2);
  const median =
    shortSides.length % 2 === 1
      ? shortSides[mid]
      : (shortSides[mid - 1] + shortSides[mid]) / 2;
  return Math.round(Math.max(16, Math.min(48, median * 0.06)));
}

/**
 * Group nodes into visual rows using vertical overlap (instead of a hardcoded pixel threshold),
 * then sort left-to-right within each row. Strictly cycle-free and deterministic.
 */
export function sortNodesReadingOrder(nodes: CanvasNode[]): CanvasNode[] {
  if (nodes.length <= 1) return [...nodes];
  const byTop = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: { items: CanvasNode[]; top: number; bottom: number }[] = [];

  for (const node of byTop) {
    const nodeBottom = node.y + node.height;
    let placed = false;
    for (const row of rows) {
      const overlap = Math.min(row.bottom, nodeBottom) - Math.max(row.top, node.y);
      const minHeight = Math.min(row.bottom - row.top, node.height);
      if (minHeight > 0 && overlap >= minHeight * 0.4) {
        row.items.push(node);
        row.top = Math.min(row.top, node.y);
        row.bottom = Math.max(row.bottom, nodeBottom);
        placed = true;
        break;
      }
    }
    if (!placed) {
      rows.push({ items: [node], top: node.y, bottom: nodeBottom });
    }
  }

  return rows.flatMap(row => row.items.sort((a, b) => a.x - b.x || a.y - b.y));
}

/**
 * Compute an adaptive column count based on node count, average node aspect ratio, and target canvas aspect ratio.
 */
export function computeAdaptiveColumnCount(nodes: CanvasNode[], targetAspect?: number): number {
  const count = nodes.length;
  if (count <= 1) return 1;

  const avgW = nodes.reduce((sum, n) => sum + Math.max(1, n.width), 0) / count;
  const avgH = nodes.reduce((sum, n) => sum + Math.max(1, n.height), 0) / count;

  let aspect = targetAspect;
  if (!aspect || !Number.isFinite(aspect) || aspect <= 0) {
    if (typeof window !== 'undefined' && window.innerHeight > 0) {
      aspect = Math.max(0.75, Math.min(2.0, window.innerWidth / window.innerHeight));
    } else {
      aspect = 1.5;
    }
  }

  const ideal = Math.round(Math.sqrt(count * (avgH / avgW) * aspect));
  return Math.max(1, Math.min(count, ideal));
}

function computeGridUpdates(
  nodes: CanvasNode[],
  anchorX: number,
  anchorY: number,
  gap: number,
  targetAspect?: number
): { id: string; updates: Partial<CanvasNode> }[] {
  const sorted = sortNodesReadingOrder(nodes);
  const cols = computeAdaptiveColumnCount(sorted, targetAspect);

  const heights = sorted.map(n => Math.max(1, n.height));
  const minH = Math.min(...heights);
  const maxH = Math.max(...heights);
  const hasMixedHeights = sorted.length > cols && maxH / minH > 1.35;

  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  if (hasMixedHeights) {
    // Two-pass column-balanced Masonry:
    // Pass 1 assigns each node to the shortest column; Pass 2 computes cumulative column X so mixed widths never overlap.
    const colNodes: CanvasNode[][] = Array.from({ length: cols }, () => []);
    const colHeights = new Array<number>(cols).fill(0);
    const colWidths = new Array<number>(cols).fill(0);

    for (const node of sorted) {
      let bestCol = 0;
      for (let c = 1; c < cols; c++) {
        if (colHeights[c] < colHeights[bestCol]) bestCol = c;
      }
      colNodes[bestCol].push(node);
      colHeights[bestCol] += node.height + gap;
      colWidths[bestCol] = Math.max(colWidths[bestCol], node.width);
    }

    let curX = anchorX;
    for (let c = 0; c < cols; c++) {
      let curY = anchorY;
      const colW = colWidths[c];
      for (const node of colNodes[c]) {
        const centeredX = curX + (colW - node.width) / 2;
        updates.push({
          id: node.id,
          updates: { x: Math.round(centeredX), y: Math.round(curY) },
        });
        curY += node.height + gap;
      }
      curX += colW + gap;
    }
  } else {
    // Uniform-height aligned grid: compute max width per column and max height per row
    const numRows = Math.ceil(sorted.length / cols);
    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(numRows).fill(0);

    sorted.forEach((node, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      colWidths[c] = Math.max(colWidths[c], node.width);
      rowHeights[r] = Math.max(rowHeights[r], node.height);
    });

    const colX: number[] = [];
    let accX = anchorX;
    for (let c = 0; c < cols; c++) {
      colX.push(accX);
      accX += colWidths[c] + gap;
    }

    const rowY: number[] = [];
    let accY = anchorY;
    for (let r = 0; r < numRows; r++) {
      rowY.push(accY);
      accY += rowHeights[r] + gap;
    }

    sorted.forEach((node, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const centeredX = colX[c] + (colWidths[c] - node.width) / 2;
      const centeredY = rowY[r] + (rowHeights[r] - node.height) / 2;
      updates.push({
        id: node.id,
        updates: { x: Math.round(centeredX), y: Math.round(centeredY) },
      });
    });
  }

  return updates;
}

function computeLineageUpdates(
  nodes: CanvasNode[],
  anchorX: number,
  anchorY: number,
  gap: number,
  targetAspect?: number
): { id: string; updates: Partial<CanvasNode> }[] {
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const undirected = new Map<string, Set<string>>();

  for (const n of nodes) {
    parentsOf.set(n.id, []);
    childrenOf.set(n.id, []);
    undirected.set(n.id, new Set());
  }

  for (const n of nodes) {
    const rawSources = 'sourceNodeIds' in n && Array.isArray(n.sourceNodeIds) ? n.sourceNodeIds : [];
    for (const srcId of rawSources) {
      if (srcId === n.id || !nodeById.has(srcId)) continue;
      parentsOf.get(n.id)!.push(srcId);
      childrenOf.get(srcId)!.push(n.id);
      undirected.get(n.id)!.add(srcId);
      undirected.get(srcId)!.add(n.id);
    }
  }

  // Find weakly connected components
  const visited = new Set<string>();
  const linkedClusters: CanvasNode[][] = [];
  const standaloneNodes: CanvasNode[] = [];

  for (const n of nodes) {
    if (visited.has(n.id)) continue;
    const queue = [n.id];
    visited.add(n.id);
    const comp: CanvasNode[] = [];
    while (queue.length > 0) {
      const id = queue.shift()!;
      const cur = nodeById.get(id);
      if (cur) comp.push(cur);
      for (const nb of undirected.get(id) || []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    if (comp.length >= 2) {
      linkedClusters.push(comp);
    } else if (comp.length === 1) {
      standaloneNodes.push(comp[0]);
    }
  }

  // No lineage links present among these nodes -> fall back cleanly to adaptive grid
  if (linkedClusters.length === 0) {
    return computeGridUpdates(nodes, anchorX, anchorY, gap, targetAspect);
  }

  // Sort clusters by earliest creation timestamp (falling back to reading order)
  const clusterSortKey = (cluster: CanvasNode[]) => {
    const times = cluster.map(n => n.createdAt).filter((t): t is number => typeof t === 'number' && t > 0);
    const minTime = times.length > 0 ? Math.min(...times) : Number.MAX_SAFE_INTEGER;
    const minY = Math.min(...cluster.map(n => n.y));
    const minX = Math.min(...cluster.map(n => n.x));
    return { minTime, minY, minX };
  };

  linkedClusters.sort((a, b) => {
    const ka = clusterSortKey(a);
    const kb = clusterSortKey(b);
    if (ka.minTime !== kb.minTime) return ka.minTime - kb.minTime;
    if (Math.abs(ka.minY - kb.minY) > gap) return ka.minY - kb.minY;
    return ka.minX - kb.minX;
  });

  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];
  const colGap = Math.round(gap * 1.6);
  const clusterGap = Math.round(gap * 2.5);
  let curClusterY = anchorY;

  for (const cluster of linkedClusters) {
    const depth = new Map<string, number>();
    const roots = cluster.filter(n => (parentsOf.get(n.id)?.length || 0) === 0);
    const seeds =
      roots.length > 0
        ? roots
        : [[...cluster].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0]];

    const queue: string[] = [];
    for (const r of seeds) {
      depth.set(r.id, 0);
      queue.push(r.id);
    }

    const maxDepthCap = cluster.length - 1;
    while (queue.length > 0) {
      const id = queue.shift()!;
      const d = depth.get(id) ?? 0;
      for (const childId of childrenOf.get(id) || []) {
        const nextD = Math.min(maxDepthCap, d + 1);
        const prevD = depth.get(childId);
        if (prevD === undefined || nextD > prevD) {
          depth.set(childId, nextD);
          if (nextD < maxDepthCap) queue.push(childId);
        }
      }
    }

    for (const n of cluster) {
      if (!depth.has(n.id)) depth.set(n.id, 0);
    }

    const maxDepth = Math.max(...Array.from(depth.values()));
    const columns: CanvasNode[][] = Array.from({ length: maxDepth + 1 }, () => []);
    for (const n of cluster) {
      columns[depth.get(n.id) ?? 0].push(n);
    }

    // Order each column: roots by media-first then createdAt; descendants by average parent rank to reduce crossings
    const rankInCol = new Map<string, number>();
    const typeOrder = (n: CanvasNode) => (n.type === 'image' ? 0 : n.type === 'video' ? 1 : 2);

    columns[0].sort((a, b) => {
      const td = typeOrder(a) - typeOrder(b);
      if (td !== 0) return td;
      return (a.createdAt || 0) - (b.createdAt || 0) || a.y - b.y;
    });
    columns[0].forEach((n, idx) => rankInCol.set(n.id, idx));

    for (let d = 1; d <= maxDepth; d++) {
      columns[d].sort((a, b) => {
        const avgParentRank = (node: CanvasNode) => {
          const ps = (parentsOf.get(node.id) || []).map(pid => rankInCol.get(pid)).filter((v): v is number => v !== undefined);
          if (ps.length === 0) return Number.MAX_SAFE_INTEGER;
          return ps.reduce((s, v) => s + v, 0) / ps.length;
        };
        const ra = avgParentRank(a);
        const rb = avgParentRank(b);
        if (ra !== rb) return ra - rb;
        return (a.createdAt || 0) - (b.createdAt || 0) || a.y - b.y;
      });
      columns[d].forEach((n, idx) => rankInCol.set(n.id, idx));
    }

    const colWidths = columns.map(col => Math.max(0, ...col.map(n => n.width)));
    const colHeights = columns.map(col =>
      col.length === 0 ? 0 : col.reduce((sum, n) => sum + n.height, 0) + gap * (col.length - 1)
    );
    const clusterHeight = Math.max(0, ...colHeights);

    let curX = anchorX;
    for (let d = 0; d <= maxDepth; d++) {
      const col = columns[d];
      if (col.length === 0) continue;
      let curY = curClusterY + (clusterHeight - colHeights[d]) / 2;
      for (const node of col) {
        const centeredX = curX + (colWidths[d] - node.width) / 2;
        updates.push({
          id: node.id,
          updates: { x: Math.round(centeredX), y: Math.round(curY) },
        });
        curY += node.height + gap;
      }
      curX += colWidths[d] + colGap;
    }

    curClusterY += clusterHeight + clusterGap;
  }

  // Place standalone nodes neatly below the lineage clusters
  if (standaloneNodes.length > 0) {
    updates.push(...computeGridUpdates(standaloneNodes, anchorX, curClusterY, gap, targetAspect));
  }

  return updates;
}

/**
 * Automatically arrange nodes neatly by generation lineage, adaptive grid/masonry, centered row, or centered column.
 */
export function autoArrangeNodes(
  nodes: CanvasNode[],
  layout: AutoArrangeLayout,
  onUpdateNodes: (updates: { id: string; updates: Partial<CanvasNode> }[]) => void,
  options?: AutoArrangeOptions
): void {
  if (nodes.length <= 1) return;

  const anchorX = options?.anchor ? options.anchor.x : Math.min(...nodes.map(n => n.x));
  const anchorY = options?.anchor ? options.anchor.y : Math.min(...nodes.map(n => n.y));
  const gap = computeAdaptiveGap(nodes);

  let updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  if (layout === 'horizontal') {
    const sorted = [...nodes].sort((a, b) => a.x - b.x || a.y - b.y);
    const maxHeight = Math.max(...sorted.map(n => n.height));
    const centerY = anchorY + maxHeight / 2;
    let curX = anchorX;
    for (const node of sorted) {
      updates.push({
        id: node.id,
        updates: {
          x: Math.round(curX),
          y: Math.round(centerY - node.height / 2),
        },
      });
      curX += node.width + gap;
    }
  } else if (layout === 'vertical') {
    const sorted = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x);
    const maxWidth = Math.max(...sorted.map(n => n.width));
    const centerX = anchorX + maxWidth / 2;
    let curY = anchorY;
    for (const node of sorted) {
      updates.push({
        id: node.id,
        updates: {
          x: Math.round(centerX - node.width / 2),
          y: Math.round(curY),
        },
      });
      curY += node.height + gap;
    }
  } else if (layout === 'lineage') {
    updates = computeLineageUpdates(nodes, anchorX, anchorY, gap, options?.targetAspect);
  } else {
    updates = computeGridUpdates(nodes, anchorX, anchorY, gap, options?.targetAspect);
  }

  if (updates.length > 0) {
    onUpdateNodes(updates);
  }
}

export type AlignType = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type DistributeType = 'horizontal' | 'vertical';

/**
 * Align selected nodes to left, center, right, top, middle, or bottom
 */
export function alignNodes(
  nodes: CanvasNode[],
  type: AlignType,
  onUpdateNodes: (updates: { id: string; updates: Partial<CanvasNode> }[]) => void
): void {
  if (nodes.length <= 1) return;

  const minX = Math.min(...nodes.map(n => n.x));
  const maxX = Math.max(...nodes.map(n => n.x + n.width));
  const minY = Math.min(...nodes.map(n => n.y));
  const maxY = Math.max(...nodes.map(n => n.y + n.height));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  nodes.forEach(node => {
    let targetX = node.x;
    let targetY = node.y;

    switch (type) {
      case 'left':
        targetX = minX;
        break;
      case 'center':
        targetX = Math.round(centerX - node.width / 2);
        break;
      case 'right':
        targetX = Math.round(maxX - node.width);
        break;
      case 'top':
        targetY = minY;
        break;
      case 'middle':
        targetY = Math.round(centerY - node.height / 2);
        break;
      case 'bottom':
        targetY = Math.round(maxY - node.height);
        break;
    }

    if (targetX !== node.x || targetY !== node.y) {
      updates.push({ id: node.id, updates: { x: targetX, y: targetY } });
    }
  });

  if (updates.length > 0) {
    onUpdateNodes(updates);
  }
}

/**
 * Distribute selected nodes evenly along horizontal or vertical axis
 */
export function distributeNodes(
  nodes: CanvasNode[],
  type: DistributeType,
  onUpdateNodes: (updates: { id: string; updates: Partial<CanvasNode> }[]) => void
): void {
  if (nodes.length <= 2) return;

  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  if (type === 'horizontal') {
    const sorted = [...nodes].sort((a, b) => a.x - b.x);
    const minX = sorted[0].x;
    const rightmost = sorted[sorted.length - 1];
    const totalSpan = rightmost.x + rightmost.width - minX;
    const totalNodeWidths = sorted.reduce((sum, n) => sum + n.width, 0);
    const remainingSpace = totalSpan - totalNodeWidths;
    const gap = Math.max(12, remainingSpace / (sorted.length - 1));

    let curX = minX;
    sorted.forEach((node, idx) => {
      if (idx === 0) {
        curX += node.width + gap;
        return;
      }
      if (idx === sorted.length - 1) return;

      const newX = Math.round(curX);
      if (newX !== node.x) {
        updates.push({ id: node.id, updates: { x: newX } });
      }
      curX += node.width + gap;
    });
  } else {
    const sorted = [...nodes].sort((a, b) => a.y - b.y);
    const minY = sorted[0].y;
    const bottommost = sorted[sorted.length - 1];
    const totalSpan = bottommost.y + bottommost.height - minY;
    const totalNodeHeights = sorted.reduce((sum, n) => sum + n.height, 0);
    const remainingSpace = totalSpan - totalNodeHeights;
    const gap = Math.max(12, remainingSpace / (sorted.length - 1));

    let curY = minY;
    sorted.forEach((node, idx) => {
      if (idx === 0) {
        curY += node.height + gap;
        return;
      }
      if (idx === sorted.length - 1) return;

      const newY = Math.round(curY);
      if (newY !== node.y) {
        updates.push({ id: node.id, updates: { y: newY } });
      }
      curY += node.height + gap;
    });
  }

  if (updates.length > 0) {
    onUpdateNodes(updates);
  }
}
