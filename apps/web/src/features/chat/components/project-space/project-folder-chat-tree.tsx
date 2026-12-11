import { ChevronDown, ChevronRight, MessageSquare } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui, type NodeKind, type ProjectNode, type ProjectNodeSummaryItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge, hasAnyUnread } from '../../../../shared/chat/priority-count-badge.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

interface TreeEntry {
  node: ProjectNode;
  depth: number;
  hasChildren: boolean;
}

/** Собирает плоский видимый список узлов дерева с учётом свёрнутых веток. */
function flattenTree(nodes: readonly ProjectNode[], collapsed: ReadonlySet<string>): TreeEntry[] {
  const byParent = new Map<string | null, ProjectNode[]>();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  const out: TreeEntry[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const node of byParent.get(parentId) ?? []) {
      const children = byParent.get(node.id) ?? [];
      out.push({ node, depth, hasChildren: children.length > 0 });
      if (children.length > 0 && !collapsed.has(node.id)) {
        walk(node.id, depth + 1);
      }
    }
  };
  walk(null, 0);
  return out;
}

/**
 * Компактное дерево папок проекта на вкладке «Папки» (#456, В3):
 * - целиком помещается слева (`w-64 lg:w-72`) при открытой правой панели обсуждения;
 * - строки `h-8`, `depth * 14px`, шеврон, `NodeKindTile size-5`, код + название с `title`;
 * - для живых отслеживаемых папок показывает `PriorityCountBadge`, для живых без
 *   непрочитанных — тихий глиф обсуждения.
 */
export function ProjectFolderChatTree({
  nodes,
  kinds,
  summaryByNodeId,
  selectedNodeId,
  onSelectNode,
}: {
  nodes: readonly ProjectNode[];
  kinds: readonly NodeKind[];
  summaryByNodeId: ReadonlyMap<string, ProjectNodeSummaryItem>;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const kindById = useMemo(() => new Map(kinds.map((k) => [k.id, k])), [kinds]);
  const entries = useMemo(() => flattenTree(nodes, collapsed), [nodes, collapsed]);

  function toggleCollapse(nodeId: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }

  return (
    <div
      role="tree"
      aria-label={ui.chat.projectSpace.foldersTreeAria}
      data-no-scrollbar
      className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto p-1.5"
    >
      {entries.map(({ node, depth, hasChildren }) => {
        const kind = kindById.get(node.kindId);
        const summary = summaryByNodeId.get(node.id);
        const isSelected = node.id === selectedNodeId;
        const isCollapsed = collapsed.has(node.id);
        const label = node.displayTitle ?? node.name;
        const hasUnread = summary ? hasAnyUnread(summary.unread) : false;

        return (
          <div
            key={node.id}
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={hasChildren ? !isCollapsed : undefined}
            style={{ paddingLeft: `${depth * 14 + 4}px` }}
            className={cn(
              'flex h-8 shrink-0 items-center gap-1.5 rounded-lg pr-2 transition-colors',
              isSelected ? 'bg-accent/70 text-foreground' : 'text-foreground/85 hover:bg-accent/40',
            )}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={label}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCollapse(node.id);
                }}
                className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                {isCollapsed ? (
                  <ChevronRight className="size-3" strokeWidth={1.75} />
                ) : (
                  <ChevronDown className="size-3" strokeWidth={1.75} />
                )}
              </button>
            ) : (
              <span className="size-5 shrink-0" aria-hidden />
            )}

            <button
              type="button"
              onClick={() => onSelectNode(node.id)}
              title={node.code ? `${node.code} · ${label}` : label}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {kind ? (
                <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
              ) : null}
              {node.code && !label.startsWith(node.code) ? (
                <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                  {node.code}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
              {hasUnread && summary ? (
                <PriorityCountBadge unread={summary.unread} size="xs" />
              ) : summary && summary.messageCount > 0 ? (
                <MessageSquare
                  className="size-3 shrink-0 text-muted-foreground/60"
                  strokeWidth={1.75}
                />
              ) : null}
            </button>
          </div>
        );
      })}
    </div>
  );
}
