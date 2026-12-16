import { ResizableLeftPane } from '../../../shared/ui/resizable-left-pane.js';
import {
  KB_TREE_DEFAULT_WIDTH,
  KB_TREE_EMBEDDED_WIDTH,
  KB_TREE_MAX_WIDTH,
  KB_TREE_MIN_WIDTH,
  kbTreeWidthStorageKey,
} from '../lib/kb-tree-utils.js';
import { KbTreeSkeleton } from './kb-space-overview.js';
import { KbTree, type KbTreeProps } from './kb-tree.js';

/** Параметры ресайзабельной левой колонки дерева базы знаний (`KbTreePane`). */
export interface KbTreePaneProps extends KbTreeProps {
  embedded: boolean;
  loading: boolean;
}

/**
 * Ресайзабельная левая панель дерева базы знаний (#1208, #1603):
 * работает на едином примитиве `ResizableLeftPane` (`200–460px`),
 * запоминает ширину в `localStorage` и сбрасывается к дефолту по двойному клику.
 */
export function KbTreePane({ embedded, loading, ...treeProps }: KbTreePaneProps) {
  const defaultWidth = embedded ? KB_TREE_EMBEDDED_WIDTH : KB_TREE_DEFAULT_WIDTH;

  return (
    <ResizableLeftPane
      as="div"
      storageKey={kbTreeWidthStorageKey(embedded)}
      defaultWidth={defaultWidth}
      minWidth={KB_TREE_MIN_WIDTH}
      maxWidth={KB_TREE_MAX_WIDTH}
      minOtherWidth={360}
    >
      {loading ? <KbTreeSkeleton /> : <KbTree {...treeProps} />}
    </ResizableLeftPane>
  );
}
