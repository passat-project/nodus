import { useMemo, useRef, useState } from 'react';
import { FolderTree } from 'lucide-react';
import type { FolderTreeNode, NodeKind, ProjectType } from '@nodus/contracts';
import { checkFolderTree, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useUpdateProjectType } from '../../api/project-catalog-mutations.js';
import { ClearFolderTreeDialog } from './folder-tree-dialogs.js';
import { FolderTreeNodeInspector } from './folder-tree-node-inspector.js';
import {
  FolderTreeHeader,
  FolderTreePalette,
  FolderTreeRow,
  MIME_KIND,
  MIME_NODE,
  treeDropPlacement,
  type FolderTreeDragItem,
  type FolderTreeDropHint,
} from './folder-tree-rows.js';
import {
  addFolderTreeNode,
  flattenFolderTree,
  isTreeDescendant,
  moveFolderTreeNode,
  moveFolderTreeNodeRelative,
  patchFolderTreeNode,
  removeFolderTreeNode,
} from './folder-tree-utils.js';

const t = ui.projectScheme.tree;

/**
 * Конструктор дерева папок типа проекта (#468 п.1–2):
 * слева — компактная библиотека видов папок (`w-60`), по центру — дерево-проводник
 * (`max-w-lg`) со сворачиванием веток и плавным DnD, справа — каноничный `SidePanel`.
 */
export function FolderTreeBuilder({
  type,
  kinds,
  canSetup,
}: {
  type: ProjectType;
  kinds: NodeKind[];
  canSetup: boolean;
}) {
  const update = useUpdateProjectType();
  const nodeFieldsQuery = useCustomFieldDefinitions('node');
  const activeKinds = useMemo(() => kinds.filter((k) => k.archivedAt === null), [kinds]);
  const kindById = useMemo(() => new Map(kinds.map((k) => [k.id, k] as const)), [kinds]);

  const savedTree = useMemo(() => type.folderTree ?? [], [type.folderTree]);
  const [draft, setDraft] = useState<FolderTreeNode[]>(savedTree);
  const [prevTypeKey, setPrevTypeKey] = useState(`${type.id}:${JSON.stringify(savedTree)}`);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dropHint, setDropHint] = useState<FolderTreeDropHint>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const dragRef = useRef<FolderTreeDragItem>(null);

  const typeKey = `${type.id}:${JSON.stringify(savedTree)}`;
  if (typeKey !== prevTypeKey) {
    setPrevTypeKey(typeKey);
    setDraft(savedTree);
    setSelectedId(null);
    setCollapsedIds(new Set());
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(savedTree);
  const problems = useMemo(() => {
    if (draft.length === 0) return [];
    const listFieldIds = new Set(
      (nodeFieldsQuery.data ?? [])
        .filter((d) => d.type === 'enum' || d.type === 'multienum')
        .map((d) => d.id),
    );
    return checkFolderTree(draft, {
      knownKindIds: new Set(kinds.map((k) => k.id)),
      activeKindIds: new Set(activeKinds.map((k) => k.id)),
      listFieldIds,
    });
  }, [draft, kinds, activeKinds, nodeFieldsQuery.data]);

  const childrenCountById = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of draft) {
      if (n.parentId) map.set(n.parentId, (map.get(n.parentId) ?? 0) + 1);
    }
    return map;
  }, [draft]);

  const visibleRows = useMemo(() => {
    const flat = flattenFolderTree(draft);
    const parentById = new Map(draft.map((n) => [n.id, n.parentId] as const));
    return flat.filter(({ node }) => {
      let cur = node.parentId;
      while (cur) {
        if (collapsedIds.has(cur)) return false;
        cur = parentById.get(cur) ?? null;
      }
      return true;
    });
  }, [draft, collapsedIds]);

  const selectedNode = draft.find((n) => n.id === selectedId) ?? null;

  const toggleCollapsed = (id: string) =>
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const ensureExpanded = (nodeId: string | null) =>
    nodeId && collapsedIds.has(nodeId) ? toggleCollapsed(nodeId) : undefined;

  const addKindAt = (kindId: string, parentId: string | null) => {
    const kind = kindById.get(kindId);
    if (!kind) return;
    const res = addFolderTreeNode(draft, { parentId, kindId, defaultName: kind.name });
    if (!res) return;
    ensureExpanded(parentId);
    setDraft(res.tree);
    setSelectedId(res.created.id);
  };

  const canDropOnNode = (targetId: string) =>
    !dragRef.current ||
    dragRef.current.kind === 'palette' ||
    (dragRef.current.nodeId !== targetId &&
      !isTreeDescendant(draft, targetId, dragRef.current.nodeId));

  const handleRowDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const placement = treeDropPlacement(e, e.currentTarget as HTMLElement);
    setDropHint(null);
    const item = dragRef.current;
    dragRef.current = null;
    if (!canSetup) return;
    const kindId =
      e.dataTransfer.getData(MIME_KIND) || (item?.kind === 'palette' ? item.kindId : '');
    if (kindId) {
      const target = draft.find((n) => n.id === targetId);
      addKindAt(kindId, placement === 'inside' ? targetId : (target?.parentId ?? null));
      return;
    }
    const draggedNodeId =
      e.dataTransfer.getData(MIME_NODE) || (item?.kind === 'node' ? item.nodeId : '');
    if (draggedNodeId && canDropOnNode(targetId)) {
      if (placement === 'inside') ensureExpanded(targetId);
      setDraft((prev) => moveFolderTreeNodeRelative(prev, draggedNodeId, targetId, placement));
    }
  };

  const handleRootDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropHint(null);
    const item = dragRef.current;
    dragRef.current = null;
    if (!canSetup) return;
    const kindId =
      e.dataTransfer.getData(MIME_KIND) || (item?.kind === 'palette' ? item.kindId : '');
    if (kindId) return void addKindAt(kindId, null);
    const draggedNodeId =
      e.dataTransfer.getData(MIME_NODE) || (item?.kind === 'node' ? item.nodeId : '');
    if (draggedNodeId) setDraft((prev) => moveFolderTreeNode(prev, draggedNodeId, null));
  };

  const saveTree = (nextTree: FolderTreeNode[]) =>
    update.mutate({
      id: type.id,
      folderTree: nextTree.length > 0 ? nextTree : null,
      kindIds: nextTree.length > 0 ? [...new Set(nextTree.map((n) => n.kindId))] : null,
    });

  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden"
      onDragOver={(e) => {
        if (!canSetup || !dragRef.current) return;
        // Глобальный allow-drop внутри конструктора исключает мигание системного курсора «запрещено».
        e.preventDefault();
        e.dataTransfer.dropEffect = dragRef.current.kind === 'palette' ? 'copy' : 'move';
      }}
    >
      {canSetup ? (
        <FolderTreePalette
          activeKinds={activeKinds}
          selectedNodeId={selectedId}
          onStartDrag={(kindId) => {
            dragRef.current = { kind: 'palette', kindId };
          }}
          onEndDrag={() => {
            dragRef.current = null;
            setDropHint(null);
          }}
          onAddKind={addKindAt}
        />
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
        <FolderTreeHeader
          hasNodes={draft.length > 0}
          canSetup={canSetup}
          dirty={dirty}
          hasProblems={problems.length > 0}
          saving={update.isPending}
          onClear={() => setClearOpen(true)}
          onSave={() => problems.length === 0 && saveTree(draft)}
        />

        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-6 pt-2 pb-6 transition-colors',
            dropHint?.kind === 'root' && 'bg-accent/25',
          )}
          onDragOver={(e) => {
            if (!canSetup) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = dragRef.current?.kind === 'palette' ? 'copy' : 'move';
            setDropHint({ kind: 'root' });
          }}
          onDragLeave={(e) => void (e.currentTarget === e.target && setDropHint(null))}
          onDrop={handleRootDrop}
        >
          {problems.length > 0 ? (
            <div className="mb-3 w-full rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
              {problems
                .map((p) => {
                  const label = draft.find((n) => n.id === p.nodeId)?.name;
                  return label ? `${label}: ${t.problems[p.code]}` : t.problems[p.code];
                })
                .join(' · ')}
            </div>
          ) : null}

          {visibleRows.length === 0 ? (
            <div className="flex w-full flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center">
              <FolderTree className="mb-2 size-8 text-muted-foreground/60" strokeWidth={1.5} />
              <p className="text-sm font-medium text-foreground">{t.emptyTitle}</p>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">{t.emptyHint}</p>
            </div>
          ) : (
            <div className="flex w-full flex-col">
              {visibleRows.map(({ node, depth }) => (
                <FolderTreeRow
                  key={node.id}
                  node={node}
                  depth={depth}
                  kind={kindById.get(node.kindId) ?? null}
                  activeKinds={activeKinds}
                  canSetup={canSetup}
                  isSelected={selectedId === node.id}
                  hasChildren={(childrenCountById.get(node.id) ?? 0) > 0}
                  isCollapsed={collapsedIds.has(node.id)}
                  rowDrop={
                    dropHint?.kind === 'node' && dropHint.nodeId === node.id
                      ? dropHint.placement
                      : null
                  }
                  onSelect={() => setSelectedId(node.id)}
                  onToggleCollapse={() => toggleCollapsed(node.id)}
                  onAddChild={(kindId) => addKindAt(kindId, node.id)}
                  onDragStart={(e) => {
                    e.stopPropagation();
                    dragRef.current = { kind: 'node', nodeId: node.id };
                    e.dataTransfer.setData(MIME_NODE, node.id);
                    e.dataTransfer.effectAllowed = 'copyMove';
                  }}
                  onDragEnd={() => {
                    dragRef.current = null;
                    setDropHint(null);
                  }}
                  onDragOver={(e) => {
                    if (!canSetup) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const effect = dragRef.current?.kind === 'palette' ? 'copy' : 'move';
                    e.dataTransfer.dropEffect = effect;
                    if (!canDropOnNode(node.id)) {
                      setDropHint(null);
                      return;
                    }
                    setDropHint({
                      kind: 'node',
                      nodeId: node.id,
                      placement: treeDropPlacement(e, e.currentTarget as HTMLElement),
                    });
                  }}
                  onDrop={(e) => handleRowDrop(e, node.id)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      <FolderTreeNodeInspector
        node={selectedNode}
        kind={selectedNode ? (kindById.get(selectedNode.kindId) ?? null) : null}
        readOnly={!canSetup}
        onPatch={(patch) =>
          selectedNode && setDraft((prev) => patchFolderTreeNode(prev, selectedNode.id, patch))
        }
        onRemove={() => {
          if (!selectedNode) return;
          setDraft((prev) => removeFolderTreeNode(prev, selectedNode.id));
          setSelectedId(null);
        }}
        onClose={() => setSelectedId(null)}
      />

      <ClearFolderTreeDialog
        open={clearOpen}
        onCancel={() => setClearOpen(false)}
        onConfirm={() => {
          setClearOpen(false);
          setDraft([]);
          setSelectedId(null);
          saveTree([]);
        }}
      />
    </div>
  );
}
