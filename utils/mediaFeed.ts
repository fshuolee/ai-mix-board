import type { CanvasNode, ImageEdits, ImageNode, VideoNode } from '../types';
import { getImageVariants } from './imageVariants';

export interface MediaFeedSlide {
  key: string;
  nodeId: string;
  variantId?: string;
  type: 'image' | 'video';
  content: string;
  driveFileId?: string;
  imageEdits?: ImageEdits;
  createdAt: number;
  node: ImageNode | VideoNode;
}

export interface MediaFeedGroup {
  id: string;
  slides: MediaFeedSlide[];
  latestAt: number;
}

function getAllSourceKeysForNode(node: ImageNode | VideoNode): string[] {
  const keys = new Set<string>();
  const collect = (ids?: string[], details?: { id: string; driveFileId?: string }[]) => {
    ids?.forEach(id => {
      if (id) keys.add(`node:${id}`);
    });
    details?.forEach(d => {
      if (d.id) keys.add(`node:${d.id}`);
      if (d.driveFileId) keys.add(`drive:${d.driveFileId}`);
    });
  };

  collect(node.generationSourceIds, node.generationSourceDetails);
  if (node.type === 'image' && node.variants?.length) {
    for (const v of node.variants) {
      collect(v.generationSourceIds, v.generationSourceDetails);
    }
  }
  return Array.from(keys);
}

/**
 * Organizes board media nodes into an Instagram-style 2D feed:
 * - Vertical axis: distinct source lineages, sorted newest-first by latest activity.
 * - Horizontal axis: related generated results (and variants) within the same lineage, sorted chronologically.
 */
export function buildMediaFeedGroups(nodes: CanvasNode[]): MediaFeedGroup[] {
  const mediaNodes = nodes.filter(
    (n): n is ImageNode | VideoNode =>
      (n.type === 'image' || n.type === 'video') &&
      n.status !== 'generating' &&
      n.status !== 'error' &&
      Boolean(n.content || n.driveFileId)
  );

  if (mediaNodes.length === 0) return [];

  // Disjoint-set union to group related media nodes by lineage
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let cur = id;
    while (parent.get(cur) !== cur) {
      cur = parent.get(cur)!;
    }
    let walk = id;
    while (parent.get(walk) !== cur) {
      const next = parent.get(walk)!;
      parent.set(walk, cur);
      walk = next;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const mediaIdSet = new Set<string>();
  const driveIdToNodeId = new Map<string, string>();

  for (const n of mediaNodes) {
    parent.set(n.id, n.id);
    mediaIdSet.add(n.id);
    if (n.driveFileId && !driveIdToNodeId.has(n.driveFileId)) {
      driveIdToNodeId.set(n.driveFileId, n.id);
    }
  }

  // Track shared external/text sources so sibling outputs from the same prompt/source group together
  const sharedSourceOwner = new Map<string, string>();

  for (const n of mediaNodes) {
    const sourceKeys = getAllSourceKeysForNode(n);
    for (const key of sourceKeys) {
      if (key.startsWith('node:')) {
        const refId = key.slice(5);
        if (mediaIdSet.has(refId)) {
          union(n.id, refId);
          continue;
        }
      } else if (key.startsWith('drive:')) {
        const refDriveId = key.slice(6);
        const ownerNodeId = driveIdToNodeId.get(refDriveId);
        if (ownerNodeId) {
          union(n.id, ownerNodeId);
          continue;
        }
      }

      const existing = sharedSourceOwner.get(key);
      if (existing) {
        union(n.id, existing);
      } else {
        sharedSourceOwner.set(key, n.id);
      }
    }
  }

  const buckets = new Map<string, Array<ImageNode | VideoNode>>();
  for (const n of mediaNodes) {
    const root = find(n.id);
    const list = buckets.get(root);
    if (list) list.push(n);
    else buckets.set(root, [n]);
  }

  const groups: MediaFeedGroup[] = [];
  for (const [rootId, groupNodes] of buckets.entries()) {
    const slides: MediaFeedSlide[] = [];
    for (const n of groupNodes) {
      if (n.type === 'image' && n.variants && n.variants.length > 1) {
        const variants = getImageVariants(n);
        for (const v of variants) {
          slides.push({
            key: `${n.id}::${v.id}`,
            nodeId: n.id,
            variantId: v.id,
            type: 'image',
            content: v.content,
            driveFileId: v.driveFileId,
            imageEdits: v.imageEdits,
            createdAt: v.createdAt || n.createdAt || 0,
            node: n,
          });
        }
      } else {
        slides.push({
          key: n.id,
          nodeId: n.id,
          variantId: n.type === 'image' ? n.activeVariantId : undefined,
          type: n.type,
          content: n.content,
          driveFileId: n.driveFileId,
          imageEdits: n.type === 'image' ? n.imageEdits : undefined,
          createdAt: n.createdAt || 0,
          node: n,
        });
      }
    }

    // Horizontal order: chronological (source -> derived results)
    slides.sort((a, b) => a.createdAt - b.createdAt);
    const latestAt = slides.reduce((max, s) => Math.max(max, s.createdAt), 0);
    groups.push({ id: rootId, slides, latestAt });
  }

  // Vertical order: newest lineage group first
  groups.sort((a, b) => b.latestAt - a.latestAt);
  return groups;
}

/**
 * Finds the initial (groupIndex, slideIndex) matching an optional target node ID.
 */
export function findFeedPosition(
  groups: MediaFeedGroup[],
  targetNodeId?: string | null
): { groupIndex: number; slideIndex: number } {
  if (!targetNodeId || groups.length === 0) {
    return { groupIndex: 0, slideIndex: 0 };
  }
  for (let g = 0; g < groups.length; g++) {
    const slides = groups[g].slides;
    // Prefer active variant if this node has multiple variants
    const activeMatch = slides.findIndex(
      s => s.nodeId === targetNodeId && s.node.type === 'image' && s.variantId === s.node.activeVariantId
    );
    if (activeMatch !== -1) return { groupIndex: g, slideIndex: activeMatch };
    const anyMatch = slides.findIndex(s => s.nodeId === targetNodeId);
    if (anyMatch !== -1) return { groupIndex: g, slideIndex: anyMatch };
  }
  return { groupIndex: 0, slideIndex: 0 };
}
