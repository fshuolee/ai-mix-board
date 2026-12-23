import type { CanvasNode, ImageNode, ProjectMetadata } from '../types';
import { generateFromNodes } from './geminiService';
import { getAccessToken, getValidAccessToken } from './googleAuthService';
import { ensureAssetsFolder, getFileParentFolderId, uploadAssetToDrive } from './googleDriveService';
import { fetchImageBlob } from './corsProxyService';
import { storeImage } from './dbService';
import { saveGeneratedImage } from './generatedImageService';
import { appendImageVariant, applyImageVariant } from '../utils/imageVariants';
import { nodeObjectUrlCache } from '../components/NodeRenderer';

async function uploadGeneratedVideoBlob(
  nodeId: string,
  videoBlob: Blob,
  fallbackToken: string | null,
  getTargetProject: () => ProjectMetadata | null
): Promise<{ driveFileId: string; driveViewLink?: string; objectUrl: string }> {
  await storeImage(nodeId, videoBlob);
  const objectUrl = URL.createObjectURL(videoBlob);
  nodeObjectUrlCache.set(nodeId, objectUrl);

  let driveFileId = nodeId;
  let driveViewLink: string | undefined;

  const activeToken = (await getValidAccessToken()) || getAccessToken() || fallbackToken;
  const targetProj = getTargetProject();
  const projFolderId =
    targetProj?.folderId ||
    (activeToken && targetProj?.spreadsheetId
      ? await getFileParentFolderId(activeToken, targetProj.spreadsheetId)
      : null);

  if (activeToken && projFolderId) {
    try {
      const assetsFolderId =
        targetProj?.assetsFolderId || (await ensureAssetsFolder(activeToken, projFolderId));
      const uploaded = await uploadAssetToDrive(
        activeToken,
        assetsFolderId,
        videoBlob,
        `video_gen_${nodeId}.mp4`
      );
      driveFileId = uploaded.fileId;
      driveViewLink = uploaded.webViewLink;

      if (driveFileId !== nodeId) {
        await storeImage(driveFileId, videoBlob, undefined, true);
        await storeImage(nodeId, videoBlob, undefined, true);
        nodeObjectUrlCache.set(driveFileId, objectUrl);
      }
    } catch (uploadErr) {
      console.warn('Drive upload failed for generated video:', uploadErr);
    }
  }

  return { driveFileId, driveViewLink, objectUrl };
}

export interface RunNodeGenerationJobOptions {
  mode: 'create' | 'retry';
  nodeId: string;
  targetNode: CanvasNode;
  sourceNodes: CanvasNode[];
  modelId: string;
  modelName?: string;
  promptSnippet?: string;
  params: Record<string, any>;
  fallbackToken: string | null;
  currentProject: ProjectMetadata | null;
  getLatestProject: () => ProjectMetadata | null;
  updateNodesAndSave: (updater: (prev: CanvasNode[]) => CanvasNode[]) => void;
  onJobDone: () => void;
  showToast?: (message: string) => void;
}

/**
 * Shared async generation runner for both new node execution (`handleExecute`) and failed node retry (`handleRetryNode`).
 * Unifies video blob/URL handling + background Drive backup, image variant persistence, text output, and error recovery.
 */
export async function runNodeGenerationJob({
  mode,
  nodeId,
  targetNode,
  sourceNodes,
  modelId,
  modelName,
  promptSnippet,
  params,
  fallbackToken,
  currentProject,
  getLatestProject,
  updateNodesAndSave,
  onJobDone,
  showToast,
}: RunNodeGenerationJobOptions): Promise<void> {
  const isRetry = mode === 'retry';
  const patchNode = (patcher: (node: CanvasNode) => CanvasNode) => {
    updateNodesAndSave(prev => {
      if (!prev.some(n => n.id === nodeId)) return prev;
      return prev.map(node => (node.id === nodeId ? patcher(node) : node));
    });
  };

  try {
    const result = await generateFromNodes(sourceNodes, modelId, params);

    if (result.type === 'video') {
      if (result.blob) {
        const { driveFileId, driveViewLink } = await uploadGeneratedVideoBlob(
          nodeId,
          result.blob,
          fallbackToken,
          () => getLatestProject() || currentProject
        );

        patchNode(node => ({
          ...node,
          type: 'video',
          width: isRetry ? 480 : node.width || 480,
          height: isRetry ? 270 : node.height || 270,
          content: driveFileId,
          driveFileId: driveFileId !== nodeId ? driveFileId : isRetry ? undefined : driveFileId,
          originalFileName: `video_${nodeId}.mp4`,
          driveViewLink,
          status: 'idle',
          errorMessage: undefined,
          updatedAt: Date.now(),
        }));
        if (isRetry) showToast?.('影片節點重試生成成功！');
      } else if (result.url) {
        const targetUrl = result.url;
        nodeObjectUrlCache.set(nodeId, targetUrl);

        patchNode(node => ({
          ...node,
          type: 'video',
          width: isRetry ? 480 : node.width || 480,
          height: isRetry ? 270 : node.height || 270,
          content: targetUrl,
          driveFileId: undefined,
          originalFileName: `video_${nodeId}.mp4`,
          driveViewLink: targetUrl,
          status: 'idle',
          errorMessage: undefined,
          updatedAt: Date.now(),
        }));
        if (isRetry) showToast?.('影片節點重試生成成功！');

        // Background CORS fetch & upload to Google Drive so other devices can play it permanently
        void (async () => {
          try {
            const fetchedBlob = await fetchImageBlob(targetUrl);
            if (!fetchedBlob) return;
            const videoBlob = fetchedBlob.type?.includes('video')
              ? fetchedBlob
              : new Blob([fetchedBlob], { type: 'video/mp4' });

            const { driveFileId, driveViewLink } = await uploadGeneratedVideoBlob(
              nodeId,
              videoBlob,
              fallbackToken,
              () => getLatestProject() || currentProject
            );

            patchNode(node => ({
              ...node,
              type: 'video',
              content: driveFileId,
              driveFileId: driveFileId !== nodeId ? driveFileId : undefined,
              driveViewLink: driveViewLink || targetUrl,
              status: 'idle',
              errorMessage: undefined,
              updatedAt: Date.now(),
            }));
          } catch (driveErr) {
            console.warn('Background video fetch/upload to Drive failed:', driveErr);
          }
        })();
      }
    } else if (result.type === 'image') {
      const imageBase = { ...targetNode, type: 'image' } as ImageNode;
      const variant = await saveGeneratedImage(result, imageBase, currentProject);
      updateNodesAndSave(previous =>
        previous.map(node => {
          if (node.id !== nodeId) return node;
          if (isRetry) {
            return {
              ...applyImageVariant({ ...node, type: 'image', variants: [variant] } as ImageNode, variant),
              updatedAt: Date.now(),
            };
          }
          if (node.type !== 'image') return node;
          return { ...appendImageVariant(node, variant), updatedAt: Date.now() };
        })
      );
    } else {
      patchNode(node => ({
        ...node,
        type: 'text',
        content: result.text,
        status: 'idle',
        errorMessage: undefined,
        updatedAt: Date.now(),
      }));
      if (isRetry) showToast?.('節點重試生成成功！');
    }
  } catch (err: any) {
    console.error(isRetry ? 'Retry generation error for node:' : 'Generation Error for job:', nodeId, err);
    const errorMsg =
      err?.message || (isRetry ? '重試失敗，請檢查 API Key 或網路設定。' : '生成失敗，請檢查 API Key 或選取節點。');
    patchNode(node => ({
      ...node,
      status: 'error',
      errorMessage: errorMsg,
      ...(!isRetry
        ? {
            generationPrompt: (node as ImageNode).generationPrompt || promptSnippet,
            generationModel: (node as ImageNode).generationModel || modelName || modelId,
            generationModelId: (node as ImageNode).generationModelId || modelId,
            generationSourceIds: (node as ImageNode).generationSourceIds || sourceNodes.map(n => n.id),
          }
        : {}),
      updatedAt: Date.now(),
    }));
    if (isRetry) showToast?.('重試生成失敗：' + (err?.message || '未知錯誤'));
  } finally {
    onJobDone();
  }
}
