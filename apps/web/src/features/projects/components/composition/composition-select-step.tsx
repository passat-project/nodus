import type {
  CustomFieldDefinition,
  FolderTreeNode,
  NodeKind,
  ProjectFolderTree,
} from '@nodus/contracts';

import type { CompositionSelection } from './composition-model.js';
import { FolderNodeField } from './composition-node-control.js';

/**
 * Разворачивает интерактивные узлы дерева типа в плоский упорядоченный список (pre-order):
 * `always` создаются автоматически и в полях ввода не мешают, а все остальные уровни
 * рендерятся единым компонентом `FolderNodeField` (для окон кнопок маршрута).
 */
function flattenInteractiveNodes(folderTree: ProjectFolderTree): FolderTreeNode[] {
  const byParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of folderTree) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
  }

  const flat: FolderTreeNode[] = [];
  const visit = (parentId: string | null) => {
    for (const node of byParent.get(parentId) ?? []) {
      if (node.mode !== 'always') flat.push(node);
      visit(node.id);
    }
  };
  visit(null);
  return flat;
}

/**
 * Список всех интерактивных полей структуры проекта для секции `project_composition`
 * в окнах кнопок маршрута («В проектирование», «Дополнить состав», #468).
 */
export function CompositionSelectStep({
  folderTree,
  kindsById,
  nodeFieldDefs,
  selection,
  disabled,
  onChange,
}: {
  folderTree: ProjectFolderTree;
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  selection: CompositionSelection;
  disabled: boolean;
  onChange: (next: CompositionSelection) => void;
}) {
  const nodes = flattenInteractiveNodes(folderTree);
  return (
    <div className="flex flex-col gap-3">
      {nodes.map((node) => (
        <FolderNodeField
          key={node.id}
          node={node}
          folderTree={folderTree}
          kind={kindsById.get(node.kindId) ?? null}
          nodeFieldDefs={nodeFieldDefs}
          selection={selection}
          disabled={disabled}
          onChange={onChange}
        />
      ))}
    </div>
  );
}
