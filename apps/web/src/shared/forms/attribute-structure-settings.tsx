import type { FolderNodeDisplay, FolderTreeNode, ProjectFolderTree } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { FolderTree, Users } from 'lucide-react';

import { SegmentedControl } from '../ui/segmented-control.js';
import type { PreviewKind } from './builder/builder-host.js';

const f = ui.projectScheme.forms;
const t = ui.projectScheme.tree;

const DISPLAY_MODES: readonly FolderNodeDisplay[] = ['chips', 'short_chips', 'select'];

/** Превью контрола узла дерева папок в конструкторе формы создания проекта (#468). */
export function previewKindOfFolderNode(mode: FolderTreeNode['mode']): PreviewKind {
  if (mode === 'checkbox') return 'toggle';
  if (mode === 'list_values') return 'select';
  return 'input';
}

/**
 * Упорядочивает интерактивные узлы дерева папок (`checkbox`, `rows`, `list_values`)
 * в порядке обхода дерева сверху вниз (`always` создаются автоматически и не требуют поля).
 */
export function orderedInteractiveFolderNodes(
  folderTree: ProjectFolderTree | null | undefined,
): FolderTreeNode[] {
  if (!folderTree || folderTree.length === 0) return [];
  const byParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of folderTree) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
  }
  const out: FolderTreeNode[] = [];
  const visit = (parentId: string | null) => {
    for (const node of byParent.get(parentId) ?? []) {
      if (node.mode !== 'always') out.push(node);
      visit(node.id);
    }
  };
  visit(null);
  return out;
}

/** Подпись узла дерева в палитре конструктора (при дублях имён добавляет имя родителя). */
export function folderNodePaletteLabel(
  node: FolderTreeNode,
  allNodes: readonly FolderTreeNode[],
  byId: ReadonlyMap<string, FolderTreeNode>,
): string {
  const duplicate = allNodes.some((other) => other.id !== node.id && other.name === node.name);
  if (!duplicate || !node.parentId) return node.name;
  const parent = byId.get(node.parentId);
  return parent ? `${parent.name} / ${node.name}` : node.name;
}

/** Настройки поля узла дерева папок в поповере конструктора формы создания проекта (#468). */
export function FolderNodeFieldSettings({
  node,
  parentName,
  display,
  readOnly,
  onDisplay,
}: {
  node: FolderTreeNode | undefined;
  parentName: string | null;
  display: FolderNodeDisplay;
  readOnly: boolean;
  onDisplay: (next: FolderNodeDisplay) => void;
}) {
  if (!node) return null;
  const locationHint = parentName
    ? f.folderNodeChildHint.replace('{parent}', parentName)
    : f.folderNodeRootHint;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <p className="text-xs font-medium text-foreground">{t.modes[node.mode]}</p>
        <p className="text-xs text-muted-foreground">{locationHint}</p>
      </div>
      {node.mode === 'list_values' ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">{f.folderNodeDisplayLabel}</p>
          <SegmentedControl<FolderNodeDisplay>
            value={display}
            disabled={readOnly}
            layout="grid"
            className="w-full"
            options={DISPLAY_MODES.map((value) => ({
              value,
              label: f.folderNodeDisplay[value],
            }))}
            onChange={onDisplay}
          />
          <p className="text-xs text-muted-foreground">{f.folderNodeDisplayHints[display]}</p>
        </div>
      ) : null}
    </div>
  );
}

/** Спокойное превью блоков структуры (`folder_tree_preview` и `starter_works`) на листе конструктора. */
export function ProjectStructureBlockPreview({ block }: { block: string }) {
  if (block === 'starter_works') {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
        <Users className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
        <span>{f.starterWorksHint}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-dashed border-border/80 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
      <FolderTree
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
        aria-hidden
      />
      <span>{f.folderTreePreviewHint}</span>
    </div>
  );
}
