import { useMemo, useState } from 'react';
import { FolderTree, GripVertical, Plus, Save, Trash2 } from 'lucide-react';
import type { FolderTreeNode, NodeKind, ProjectType } from '@nodus/contracts';
import { checkFolderTree, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { useUpdateProjectType } from '../../api/project-catalog-mutations.js';
import { AddChildPopover, ClearFolderTreeDialog } from './folder-tree-dialogs.js';
import { FolderTreeNodeInspector } from './folder-tree-node-inspector.js';
import {
  addFolderTreeNode,
  flattenFolderTree,
  moveFolderTreeNode,
  patchFolderTreeNode,
  removeFolderTreeNode,
} from './folder-tree-utils.js';

const t = ui.projectScheme.tree;
const MIME_KIND = 'application/x-nodus-kind';
const MIME_NODE = 'application/x-nodus-tree-node';

/**
 * Конструктор дерева папок типа проекта (#468 п.1–2):
 * слева — палитра типов папок портала (drag source + кнопка «+ в корень»),
 * по центру — ветвистое дерево с HTML5 Drag-and-Drop и кнопкой «+ внутрь»,
 * справа — инспектор выбранного узла (режим, список, пресеты полей).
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
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);

  const typeKey = `${type.id}:${JSON.stringify(savedTree)}`;
  if (typeKey !== prevTypeKey) {
    setPrevTypeKey(typeKey);
    setDraft(savedTree);
    setSelectedId(null);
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

  const rows = useMemo(() => flattenFolderTree(draft), [draft]);
  const selectedNode = draft.find((n) => n.id === selectedId) ?? null;

  const addKindAt = (kindId: string, parentId: string | null) => {
    const kind = kindById.get(kindId);
    if (!kind) return;
    const res = addFolderTreeNode(draft, { parentId, kindId, defaultName: kind.name });
    if (!res) return;
    setDraft(res.tree);
    setSelectedId(res.created.id);
  };

  const handleDrop = (e: React.DragEvent, targetParentId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    if (!canSetup) return;
    const kindId = e.dataTransfer.getData(MIME_KIND);
    if (kindId) {
      addKindAt(kindId, targetParentId);
      return;
    }
    const draggedNodeId = e.dataTransfer.getData(MIME_NODE);
    if (draggedNodeId) {
      setDraft((prev) => moveFolderTreeNode(prev, draggedNodeId, targetParentId));
    }
  };

  const saveTree = () => {
    if (problems.length > 0) return;
    update.mutate({
      id: type.id,
      folderTree: draft.length > 0 ? draft : null,
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <FolderTree className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="whitespace-nowrap text-sm font-medium text-foreground">
            {t.treeTitle}
          </span>
          {draft.length > 0 ? (
            <NodeChip tone="info" className="shrink-0 whitespace-nowrap">
              {t.lawActiveBadge}
            </NodeChip>
          ) : null}
        </div>
        {canSetup ? (
          <div className="flex shrink-0 items-center gap-2">
            {draft.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setClearOpen(true)}
                disabled={update.isPending}
              >
                <Trash2 data-icon="inline-start" className="size-4" strokeWidth={1.75} />
                {t.clearTree}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              disabled={!dirty || problems.length > 0 || update.isPending}
              onClick={saveTree}
            >
              <Save data-icon="inline-start" className="size-4" strokeWidth={1.75} />
              {t.saveTree}
            </Button>
          </div>
        ) : null}
      </div>

      {/* Палитра типов папок портала — горизонтальная полоса с drag-and-drop и быстрым добавлением */}
      {canSetup ? (
        <div className="flex shrink-0 flex-col gap-2 border-b border-border/70 bg-muted/20 px-4 py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-foreground">{t.paletteTitle}</span>
            <span className="text-xs text-muted-foreground">{t.paletteHint}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {activeKinds.map((kind) => (
              <button
                key={kind.id}
                type="button"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(MIME_KIND, kind.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => addKindAt(kind.id, null)}
                title={t.addToRoot}
                className="inline-flex cursor-grab items-center gap-1.5 rounded-lg border border-border/70 bg-background px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent/50 active:cursor-grabbing"
              >
                <NodeKindTile icon={kind.icon} color={kind.color} className="size-4 rounded" />
                <span className="optical-center">{kind.name}</span>
                <Plus className="size-3 text-muted-foreground" strokeWidth={1.75} />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Центральная зона: ветвистое дерево */}
        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto p-4 transition-colors',
            dropTarget === '__root__' && 'bg-accent/30',
          )}
          onDragOver={(e) => {
            if (!canSetup) return;
            e.preventDefault();
            setDropTarget('__root__');
          }}
          onDragLeave={() => setDropTarget((curr) => (curr === '__root__' ? null : curr))}
          onDrop={(e) => handleDrop(e, null)}
        >
          {problems.length > 0 ? (
            <div className="mb-3 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
              {problems
                .map((p) => {
                  const label = draft.find((n) => n.id === p.nodeId)?.name;
                  const msg = t.problems[p.code];
                  return label ? `${label}: ${msg}` : msg;
                })
                .join(' · ')}
            </div>
          ) : null}

          {rows.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/15 p-8 text-center">
              <FolderTree className="mb-2 size-8 text-muted-foreground/60" strokeWidth={1.5} />
              <p className="text-sm font-medium text-foreground">{t.emptyTitle}</p>
              <p className="mt-1 max-w-md text-xs text-muted-foreground">{t.emptyHint}</p>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {rows.map(({ node, depth }) => {
                const kind = kindById.get(node.kindId) ?? null;
                const isSelected = selectedId === node.id;
                const isOver = dropTarget === node.id;
                return (
                  <div
                    key={node.id}
                    draggable={canSetup}
                    onDragStart={(e) => {
                      e.stopPropagation();
                      e.dataTransfer.setData(MIME_NODE, node.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (!canSetup) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDropTarget(node.id);
                    }}
                    onDragLeave={(e) => {
                      e.stopPropagation();
                      setDropTarget((curr) => (curr === node.id ? null : curr));
                    }}
                    onDrop={(e) => handleDrop(e, node.id)}
                    onClick={() => setSelectedId(node.id)}
                    style={{ marginLeft: `${depth * 16}px` }}
                    className={cn(
                      'flex items-center gap-2 rounded-lg border px-2.5 py-2 text-sm transition-colors',
                      isSelected
                        ? 'border-primary/60 bg-accent/50'
                        : 'border-border/70 bg-background hover:bg-accent/25',
                      isOver && 'ring-2 ring-primary/60',
                    )}
                  >
                    {canSetup ? (
                      <GripVertical
                        className="size-4 shrink-0 text-muted-foreground/60"
                        strokeWidth={1.75}
                      />
                    ) : null}
                    {kind ? (
                      <NodeKindTile
                        icon={kind.icon}
                        color={kind.color}
                        className="size-6 shrink-0 rounded-md"
                      />
                    ) : null}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span
                        className="truncate font-medium leading-tight text-foreground"
                        title={node.name}
                      >
                        {node.name}
                      </span>
                      <span className="text-[11px] leading-tight text-muted-foreground">
                        {t.modes[node.mode]}
                      </span>
                    </div>
                    {canSetup ? (
                      <AddChildPopover
                        kinds={activeKinds}
                        onPick={(kindId) => addKindAt(kindId, node.id)}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Правый инспектор выбранного узла */}
        {selectedNode ? (
          <FolderTreeNodeInspector
            node={selectedNode}
            kind={kindById.get(selectedNode.kindId) ?? null}
            readOnly={!canSetup}
            onPatch={(patch) =>
              setDraft((prev) => patchFolderTreeNode(prev, selectedNode.id, patch))
            }
            onRemove={() => {
              setDraft((prev) => removeFolderTreeNode(prev, selectedNode.id));
              setSelectedId(null);
            }}
            onClose={() => setSelectedId(null)}
          />
        ) : null}
      </div>

      <ClearFolderTreeDialog
        open={clearOpen}
        onCancel={() => setClearOpen(false)}
        onConfirm={() => {
          setClearOpen(false);
          setDraft([]);
          setSelectedId(null);
          update.mutate({ id: type.id, folderTree: null });
        }}
      />
    </div>
  );
}
