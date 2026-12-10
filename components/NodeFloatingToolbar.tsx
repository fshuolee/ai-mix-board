import React from 'react';
import {
  ClipboardCopy,
  Copy,
  Download,
  ExternalLink,
  Info,
  Maximize2,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { CanvasNode, ImageNode, VideoNode } from '../types';

export interface NodeFloatingToolbarProps {
  node: CanvasNode;
  zoom: number;
  isMedia: boolean;
  isLocked: boolean;
  isEditing: boolean;
  hasImageUrl: boolean;
  onToggleTextEdit: () => void;
  onOpenImageEditor: () => void;
  onOpenMediaViewer?: (node: CanvasNode) => void;
  onShowInfo?: (node: CanvasNode) => void;
  onDownloadNode?: (node: CanvasNode) => void;
  onCopyNode?: (node: CanvasNode) => void;
  onDuplicateNode?: (node: CanvasNode) => void;
  onDeleteNode?: (nodeId: string) => void;
}

/**
 * Inverse-scaled floating action bar rendered above a single selected canvas node.
 */
export const NodeFloatingToolbar: React.FC<NodeFloatingToolbarProps> = ({
  node,
  zoom,
  isMedia,
  isLocked,
  isEditing,
  hasImageUrl,
  onToggleTextEdit,
  onOpenImageEditor,
  onOpenMediaViewer,
  onShowInfo,
  onDownloadNode,
  onCopyNode,
  onDuplicateNode,
  onDeleteNode,
}) => {
  const mediaNode = isMedia ? (node as ImageNode | VideoNode) : null;

  return (
    <div
      className="absolute -top-3 left-0 flex items-center gap-0.5 bg-gray-900/95 backdrop-blur-md border border-gray-700/80 p-1 rounded-xl shadow-2xl z-30 pointer-events-auto"
      style={{
        transform: `translateY(-100%) scale(${1 / zoom})`,
        transformOrigin: 'bottom left',
      }}
      onPointerDown={e => e.stopPropagation()}
    >
      {isMedia && onOpenMediaViewer && !isLocked && (
        <button
          type="button"
          onClick={() => onOpenMediaViewer(node)}
          className="p-2 sm:p-1.5 text-gray-300 hover:text-indigo-300 hover:bg-gray-800 rounded-lg transition-colors cursor-pointer"
          title="全螢幕純看圖"
          aria-label="全螢幕純看圖"
        >
          <Maximize2 className="w-3.5 h-3.5 text-indigo-400" />
        </button>
      )}

      {node.type === 'text' && !isLocked && (
        <button
          onMouseDown={e => e.preventDefault()}
          onClick={onToggleTextEdit}
          className={`p-2 sm:p-1.5 rounded-lg transition-colors ${
            isEditing
              ? 'bg-blue-600 text-white'
              : 'text-gray-300 hover:text-amber-300 hover:bg-gray-800'
          }`}
          title={isEditing ? '完成文字編輯' : '編輯文字提示詞'}
          aria-label={isEditing ? '完成文字編輯' : '編輯文字提示詞'}
        >
          <Pencil className="w-3.5 h-3.5 text-amber-400" />
        </button>
      )}

      {node.type === 'image' && hasImageUrl && !isLocked && (
        <button
          onClick={onOpenImageEditor}
          className="p-2 sm:p-1.5 text-gray-300 hover:text-amber-300 hover:bg-gray-800 rounded-lg transition-colors"
          title="編輯圖片（標記／裁切／去背）"
          aria-label="編輯圖片"
        >
          <Pencil className="w-3.5 h-3.5 text-amber-400" />
        </button>
      )}

      {onShowInfo && (
        <button
          onClick={() => onShowInfo(node)}
          className="p-2 sm:p-1.5 text-gray-300 hover:text-blue-300 hover:bg-gray-800 rounded-lg transition-colors"
          title="檢視節點詳細資訊 (Info)"
        >
          <Info className="w-3.5 h-3.5 text-blue-400" />
        </button>
      )}

      {onDownloadNode && (
        <button
          onClick={() => onDownloadNode(node)}
          className="p-2 sm:p-1.5 text-gray-300 hover:text-emerald-300 hover:bg-gray-800 rounded-lg transition-colors"
          title={
            node.type === 'video'
              ? '下載影片檔案 (.mp4)'
              : node.type === 'image'
              ? '下載原始圖片'
              : '下載文字內容 (.txt)'
          }
        >
          <Download className="w-3.5 h-3.5 text-emerald-400" />
        </button>
      )}

      {node.type === 'image' && onCopyNode && (
        <button
          onClick={() => onCopyNode(node)}
          className="p-2 sm:p-1.5 text-gray-300 hover:text-blue-300 hover:bg-gray-800 rounded-lg transition-colors"
          title="複製圖片到剪貼簿"
          aria-label="複製圖片到剪貼簿"
        >
          <ClipboardCopy className="w-3.5 h-3.5 text-blue-400" />
        </button>
      )}

      {onDuplicateNode && (
        <button
          onClick={() => onDuplicateNode(node)}
          className="p-2 sm:p-1.5 text-gray-300 hover:text-blue-300 hover:bg-gray-800 rounded-lg transition-colors"
          title="在畫布上製作複本"
        >
          <Copy className="w-3.5 h-3.5 text-blue-400" />
        </button>
      )}

      {mediaNode?.driveViewLink && (
        <a
          href={mediaNode.driveViewLink}
          target="_blank"
          rel="noopener noreferrer"
          className="p-2 sm:p-1.5 text-gray-300 hover:text-emerald-400 hover:bg-gray-800 rounded-lg transition-colors"
          title="在 Google Drive 開啟此檔案"
        >
          <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
        </a>
      )}

      {onDeleteNode && (
        <button
          onClick={() => onDeleteNode(node.id)}
          className="p-2 sm:p-1.5 text-gray-400 hover:text-red-400 hover:bg-gray-800 rounded-lg transition-colors"
          title="刪除節點 (Delete)"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
};

export default NodeFloatingToolbar;
