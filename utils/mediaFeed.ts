import type { CanvasNode, ImageEdits, ImageNode, SourceDetail, VideoNode } from '../types';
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

interface ExtractedSources {
  /** Canonical keys of image/video sources (either an on-board media nodeId, or 'drive:...' / 'node:...'). */
  mediaSources: string[];
  /** Canonical keys of text prompt sources ('text:...'). Only used when mediaSources is empty. */
  textSources: string[];
}

function extractNodeSources(
  node: ImageNode | VideoNode,
  nodeById: Map<string, CanvasNode>,
  mediaIdSet: Set<string>,
  driveIdToNodeId: Map<string, string>
): ExtractedSources {
  const mediaSet = new Set<string>();
  const textSet = new Set<string>();

  const addDetail = (d: SourceDetail) => {
    if (d.type === 'text') {
      if (d.id) textSet.add(`text:${d.id}`);
      return;
    }
    if (d.id && mediaIdSet.has(d.id)) {
      mediaSet.add(d.id);
    } else if (d.driveFileId && driveIdToNodeId.has(d.driveFileId)) {
      mediaSet.add(driveIdToNodeId.get(d.driveFileId)!);
    } else if (d.driveFileId) {
      mediaSet.add(`drive:${d.driveFileId}`);
    } else if (d.id) {
      mediaSet.add(`node:${d.id}`);
    }
  };

  const collect = (ids?: string[], details?: SourceDetail[]) => {
    if (details && details.length > 0) {
      for (const d of details) addDetail(d);
      return;
    }
    if (ids && ids.length > 0) {
      for (const id of ids) {
        if (!id) continue;
        const ref = nodeById.get(id);
        if (ref?.type === 'text') {
          textSet.add(`text:${id}`);
        } else if (mediaIdSet.has(id)) {
          mediaSet.add(id);
        } else {
          // Unknown/deleted source node without SourceDetail: treat conservatively as its own source ID
          textSet.add(`unknown:${id}`);
        }
      }
    }
  };

  // Prefer the node's own generation recipe; if empty and variants exist, inspect active/first variant
  collect(node.generationSourceIds, node.generationSourceDetails);
  if (mediaSet.size === 0 && textSet.size === 0 && node.type === 'image' && node.variants?.length) {
    const active = node.variants.find(v => v.id === node.activeVariantId) || node.variants[0];
    if (active) {
      collect(active.generationSourceIds, active.generationSourceDetails);
    }
  }

  return {
    mediaSources: Array.from(mediaSet).sort(),
    textSources: Array.from(textSet).sort(),
  };
}

/**
 * Organizes board media nodes into an Instagram-style 2D feed:
 * - Vertical axis: distinct source lineages, sorted newest-first by latest activity.
 * - Horizontal axis: ONLY directly related generated results (and variants) from the same source,
 *   sorted chronologically.
 *
 * Grouping rules (explicitly prevents unrelated images from merging via shared text prompts or multi-image mixes):
 * 1. Single image/video source: follows the single-parent lineage chain back to its root source image
 *    (e.g. A -> A1 -> A2 all share row `lineage:A`).
 * 2. Multiple image/video sources (mix/composite): grouped by the exact sorted combination of sources
 *    (`mix:A+B`), so sibling mixes sit left/right without fusing A's row and B's row together.
 * 3. Pure text-to-image (0 media sources, 1+ text sources): grouped by exact text source set (`text:...`).
 * 4. Standalone source/uploaded media (0 sources): owns its own row `lineage:<nodeId>`.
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

  const nodeById = new Map<string, CanvasNode>(nodes.map(n => [n.id, n]));
  const mediaIdSet = new Set<string>();
  const driveIdToNodeId = new Map<string, string>();

  for (const n of mediaNodes) {
    mediaIdSet.add(n.id);
    if (n.driveFileId && !driveIdToNodeId.has(n.driveFileId)) {
      driveIdToNodeId.set(n.driveFileId, n.id);
    }
    if (n.type === 'image' && n.variants?.length) {
      for (const v of n.variants) {
        if (v.driveFileId && !driveIdToNodeId.has(v.driveFileId)) {
          driveIdToNodeId.set(v.driveFileId, n.id);
        }
      }
    }
  }

  const sourcesByNodeId = new Map<string, ExtractedSources>();
  for (const n of mediaNodes) {
    sourcesByNodeId.set(n.id, extractNodeSources(n, nodeById, mediaIdSet, driveIdToNodeId));
  }

  // Follow single-image-parent chains (A -> A1 -> A2) up to the root source without crossing multi-source mixes
  const resolveSingleImageRoot = (startId: string): string => {
    const visited = new Set<string>([startId]);
    let cur = startId;
    while (true) {
      const info = sourcesByNodeId.get(cur);
      if (!info || info.mediaSources.length !== 1) return cur;
      const parentKey = info.mediaSources[0];
      if (!mediaIdSet.has(parentKey) || visited.has(parentKey)) {
        return parentKey;
      }
      visited.add(parentKey);
      cur = parentKey;
    }
  };

  const buckets = new Map<string, Array<ImageNode | VideoNode>>();
  for (const n of mediaNodes) {
    const info = sourcesByNodeId.get(n.id)!;
    let groupKey: string;

    if (info.mediaSources.length === 1) {
      const singleSrc = info.mediaSources[0];
      if (mediaIdSet.has(singleSrc)) {
        const root = resolveSingleImageRoot(singleSrc);
        groupKey = mediaIdSet.has(root) ? `lineage:${root}` : `ext-media:${root}`;
      } else {
        groupKey = `ext-media:${singleSrc}`;
      }
    } else if (info.mediaSources.length >= 2) {
      groupKey = `mix:${info.mediaSources.join('+')}`;
    } else if (info.textSources.length > 0) {
      groupKey = `text:${info.textSources.join('+')}`;
    } else {
      groupKey = `lineage:${n.id}`;
    }

    const list = buckets.get(groupKey);
    if (list) list.push(n);
    else buckets.set(groupKey, [n]);
  }

  const groups: MediaFeedGroup[] = [];
  for (const [groupKey, groupNodes] of buckets.entries()) {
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
    groups.push({ id: groupKey, slides, latestAt });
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
