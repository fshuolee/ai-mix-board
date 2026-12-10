import React from 'react';

export type ResizeDirection = 'se' | 's' | 'e' | 'sw' | 'w' | 'ne' | 'n' | 'nw';

interface NodeResizeHandlesProps {
  isSelected: boolean;
  onStartResize: (e: React.PointerEvent, dir: ResizeDirection) => void;
}

const CORNERS: Array<{ dir: ResizeDirection; className: string }> = [
  { dir: 'se', className: '-bottom-2.5 -right-2.5 sm:-bottom-1.5 sm:-right-1.5 cursor-nwse-resize' },
  { dir: 'sw', className: '-bottom-2.5 -left-2.5 sm:-bottom-1.5 sm:-left-1.5 cursor-nesw-resize' },
  { dir: 'ne', className: '-top-2.5 -right-2.5 sm:-top-1.5 sm:-right-1.5 cursor-nesw-resize' },
  { dir: 'nw', className: '-top-2.5 -left-2.5 sm:-top-1.5 sm:-left-1.5 cursor-nwse-resize' },
];

const EDGES: Array<{ dir: ResizeDirection; className: string }> = [
  { dir: 'e', className: 'top-2.5 bottom-2.5 -right-1 w-2.5 cursor-ew-resize' },
  { dir: 'w', className: 'top-2.5 bottom-2.5 -left-1 w-2.5 cursor-ew-resize' },
  { dir: 's', className: '-bottom-1 left-2.5 right-2.5 h-2.5 cursor-ns-resize' },
  { dir: 'n', className: '-top-1 left-2.5 right-2.5 h-2.5 cursor-ns-resize' },
];

/**
 * 8-way resize hit targets (4 touch-friendly corners + 4 edges) for canvas nodes.
 */
export const NodeResizeHandles: React.FC<NodeResizeHandlesProps> = ({ isSelected, onStartResize }) => (
  <>
    {CORNERS.map(({ dir, className }) => (
      <div
        key={dir}
        className={`absolute w-6 h-6 sm:w-4 sm:h-4 z-20 flex items-center justify-center ${className}`}
        onPointerDown={e => onStartResize(e, dir)}
      >
        {isSelected && (
          <span className="w-2.5 h-2.5 sm:hidden rounded-full bg-blue-500 ring-2 ring-gray-950 shadow" />
        )}
      </div>
    ))}
    {EDGES.map(({ dir, className }) => (
      <div
        key={dir}
        className={`absolute z-20 ${className}`}
        onPointerDown={e => onStartResize(e, dir)}
      />
    ))}
  </>
);

export default NodeResizeHandles;
