import { useCallback, type MutableRefObject } from 'react';
import type { BoardMetadata, CanvasNode, ProjectMetadata } from '../types';
import type { ToastTone } from '../components/CanvasNotices';
import {
  downloadSingleNode,
  batchDownloadNodes,
  exportBoardToPng,
} from '../utils/canvasUtils';

interface UseBoardExportOptions {
  currentBoardNodes: CanvasNode[];
  selectedNodeIds: Set<string>;
  boards: BoardMetadata[];
  currentBoardId: string;
  currentProject: ProjectMetadata | null;
  isCurrentBoardLockedRef: MutableRefObject<boolean>;
  showToast: (message: string, tone?: ToastTone) => void;
}

/**
 * Encapsulates single-node download, multi-selection batch download,
 * full-board PNG export, and download-all-media actions.
 */
export function useBoardExport({
  currentBoardNodes,
  selectedNodeIds,
  boards,
  currentBoardId,
  currentProject,
  isCurrentBoardLockedRef,
  showToast,
}: UseBoardExportOptions) {
  const handleDownloadSingleNode = useCallback(
    async (node: CanvasNode) => {
      if (isCurrentBoardLockedRef.current) {
        showToast('機敏畫布鎖定中，無法下載', 'warning');
        return;
      }
      showToast(`正在準備下載 ${node.type === 'video' ? '影片' : node.type === 'image' ? '圖片' : '文字'}...`);
      try {
        const ok = await downloadSingleNode(node);
        showToast(ok ? '檔案已開始下載' : '無法下載：找不到檔案資源');
      } catch (err) {
        console.error('Download single node error:', err);
        showToast('下載失敗，請稍後再試');
      }
    },
    [isCurrentBoardLockedRef, showToast]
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
      showToast(
        failCount === 0
          ? `已完成下載 ${successCount} 個檔案`
          : `下載完成：成功 ${successCount} 個，失敗 ${failCount} 個`
      );
    } catch (err) {
      console.error('Batch download error:', err);
      showToast('批次下載發生錯誤');
    }
  }, [currentBoardNodes, selectedNodeIds, isCurrentBoardLockedRef, showToast]);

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
      showToast(ok ? '畫布完整圖片已成功匯出並下載！' : '畫布圖片匯出失敗');
    } catch (err) {
      console.error('Export board image error:', err);
      showToast('匯出畫布圖片時發生錯誤');
    }
  }, [currentBoardNodes, boards, currentBoardId, currentProject?.name, isCurrentBoardLockedRef, showToast]);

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
      showToast(
        failCount === 0
          ? `已成功下載 ${media.length} 個媒體檔案`
          : `下載完成：成功 ${successCount} 個，失敗 ${failCount} 個`
      );
    } catch (err) {
      console.error('Download all board media error:', err);
      showToast('下載媒體檔案時發生錯誤');
    }
  }, [currentBoardNodes, isCurrentBoardLockedRef, showToast]);

  return {
    handleDownloadSingleNode,
    handleDownloadSelectedNodes,
    handleExportBoardImage,
    handleDownloadAllBoardImages,
  };
}
