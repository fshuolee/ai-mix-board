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

/**
 * Automatically arrange selected nodes neatly into a grid, row, or column
 */
export function autoArrangeNodes(
  nodes: CanvasNode[],
  layout: 'grid' | 'horizontal' | 'vertical',
  onUpdateNodes: (updates: { id: string; updates: Partial<CanvasNode> }[]) => void
): void {
  if (nodes.length <= 1) return;

  // Sort nodes primarily by Y, then X to preserve intuitive reading/creation order
  const sorted = [...nodes].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 60) return a.y - b.y;
    return a.x - b.x;
  });

  const minX = Math.min(...nodes.map(n => n.x));
  const minY = Math.min(...nodes.map(n => n.y));
  const gap = 24;

  const updates: { id: string; updates: Partial<CanvasNode> }[] = [];

  if (layout === 'horizontal') {
    let curX = minX;
    sorted.forEach(node => {
      updates.push({ id: node.id, updates: { x: Math.round(curX), y: Math.round(minY) } });
      curX += node.width + gap;
    });
  } else if (layout === 'vertical') {
    let curY = minY;
    sorted.forEach(node => {
      updates.push({ id: node.id, updates: { x: Math.round(minX), y: Math.round(curY) } });
      curY += node.height + gap;
    });
  } else {
    // Grid layout: intelligently choose number of columns based on count
    const count = sorted.length;
    let cols = 2;
    if (count >= 10) cols = 4;
    else if (count >= 5) cols = 3;
    else if (count <= 3) cols = count;

    let curX = minX;
    let curY = minY;
    let rowMaxHeight = 0;
    let colIndex = 0;

    sorted.forEach(node => {
      if (colIndex >= cols) {
        colIndex = 0;
        curX = minX;
        curY += rowMaxHeight + gap;
        rowMaxHeight = 0;
      }

      updates.push({ id: node.id, updates: { x: Math.round(curX), y: Math.round(curY) } });
      curX += node.width + gap;
      rowMaxHeight = Math.max(rowMaxHeight, node.height);
      colIndex++;
    });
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
