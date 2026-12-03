import { useRef, useState } from 'react';

import { CardDataSplitter } from '../../../shared/ui/entity-card/card-data-splitter.js';
import {
  KB_TREE_DEFAULT_WIDTH,
  KB_TREE_EMBEDDED_WIDTH,
  KB_TREE_MAX_WIDTH,
  KB_TREE_MIN_WIDTH,
  readKbTreeWidth,
  writeKbTreeWidth,
} from '../lib/kb-tree-utils.js';
import { KbTreeSkeleton } from './kb-space-overview.js';
import { KbTree, type KbTreeProps } from './kb-tree.js';

/** Параметры ресайзабельной левой колонки дерева базы знаний (`KbTreePane`). */
export interface KbTreePaneProps extends KbTreeProps {
  embedded: boolean;
  loading: boolean;
}

/**
 * Ресайзабельная левая панель дерева базы знаний (#1208):
 * тянется за правую границу перегородкой `CardDataSplitter` (`200–460px`),
 * запоминает ширину в `localStorage` и сбрасывается к дефолту по двойному клику.
 */
export function KbTreePane({ embedded, loading, ...treeProps }: KbTreePaneProps) {
  /** DOM-ссылка колонки для императивного ресайза без ререндера на каждый пиксель. */
  const colRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(() => readKbTreeWidth(embedded));
  const defaultWidth = embedded ? KB_TREE_EMBEDDED_WIDTH : KB_TREE_DEFAULT_WIDTH;

  /** Фиксирует новую ширину колонки после отпускания ручки и сохраняет в `localStorage`. */
  const handleCommit = (next: number) => {
    setWidth(next);
    writeKbTreeWidth(embedded, next);
  };

  /** Сбрасывает ширину колонки к каноническому дефолту по двойному клику или Enter. */
  const handleReset = () => {
    const el = colRef.current;
    if (el) {
      el.style.width = `${defaultWidth}px`;
      el.style.minWidth = `${defaultWidth}px`;
    }
    handleCommit(defaultWidth);
  };

  return (
    <div
      ref={colRef}
      style={{ width: `${width}px`, minWidth: `${width}px` }}
      className="relative flex h-full shrink-0 flex-col border-r border-border bg-card"
    >
      {loading ? <KbTreeSkeleton /> : <KbTree {...treeProps} />}
      <CardDataSplitter
        dataRef={colRef}
        dataW={width}
        min={KB_TREE_MIN_WIDTH}
        max={KB_TREE_MAX_WIDTH}
        onCommit={handleCommit}
        onReset={handleReset}
      />
    </div>
  );
}
