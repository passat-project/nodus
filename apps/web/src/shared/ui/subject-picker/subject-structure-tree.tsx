import { Building2, ChevronDown, ChevronRight, Crown, FolderTree, Users } from 'lucide-react';
import { useState } from 'react';
import {
  actorTokenKey,
  filtersStrings,
  type ActorToken,
  type DepartmentNode,
  type UserListItem,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../person-avatar.js';

/**
 * Раскрываемое дерево управленческих подразделений для вкладки «Структура» в `SubjectPicker` (#1319 / #1444).
 * На каждом отделе доступны 3 действия: «Руководитель» (если назначен), «Отдел» (без подотделов)
 * и «Отдел и подотделы», а также раскрытие сотрудников отдела.
 */
export function SubjectStructureTree({
  nodes,
  usersByDept,
  selectedKeys,
  onToggle,
}: {
  nodes: readonly DepartmentNode[];
  usersByDept: ReadonlyMap<string, readonly UserListItem[]>;
  selectedKeys: ReadonlySet<string>;
  onToggle: (token: ActorToken, label: string) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(nodes.slice(0, 2).map((n) => n.id)),
  );
  const s = filtersStrings.subjectPicker;

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderNode = (node: DepartmentNode, depth: number) => {
    if (!node.isActive) return null;
    const isOpen = expanded.has(node.id);
    const members = usersByDept.get(node.id) ?? [];
    const hasChildren = node.children.some((c) => c.isActive) || members.length > 0;
    const deptOnlyToken: ActorToken = {
      kind: 'department',
      id: node.id,
      includeSubdepartments: false,
    };
    const deptSubsToken: ActorToken = {
      kind: 'department',
      id: node.id,
      includeSubdepartments: true,
    };
    const headToken: ActorToken = { kind: 'department_head', id: node.id };

    const onlySelected = selectedKeys.has(actorTokenKey(deptOnlyToken));
    const subsSelected = selectedKeys.has(actorTokenKey(deptSubsToken));
    const headSelected = selectedKeys.has(actorTokenKey(headToken));

    return (
      <div key={node.id}>
        <div
          className="group flex items-center gap-1 rounded-md py-1 pr-1.5 hover:bg-accent/50"
          style={{ paddingLeft: `${depth * 14 + 4}px` }}
        >
          <button
            type="button"
            onClick={() => hasChildren && toggleExpand(node.id)}
            aria-expanded={hasChildren ? isOpen : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' && hasChildren && !isOpen) {
                e.preventDefault();
                toggleExpand(node.id);
              }
              if (e.key === 'ArrowLeft' && isOpen) {
                e.preventDefault();
                toggleExpand(node.id);
              }
            }}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 text-left',
              hasChildren ? 'cursor-pointer' : 'cursor-default',
            )}
          >
            <span
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground',
                !hasChildren && 'opacity-0',
              )}
            >
              {isOpen ? (
                <ChevronDown className="size-3" strokeWidth={1.75} />
              ) : (
                <ChevronRight className="size-3" strokeWidth={1.75} />
              )}
            </span>
            <Building2 className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {node.name}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
            {node.headId ? (
              <button
                type="button"
                title={s.departmentHead}
                onClick={() => onToggle(headToken, node.name)}
                className={cn(
                  'flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors',
                  headSelected
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                <Crown className="size-3" strokeWidth={1.75} />
              </button>
            ) : null}
            <button
              type="button"
              title={s.departmentOnly}
              onClick={() => onToggle(deptOnlyToken, node.name)}
              className={cn(
                'flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors',
                onlySelected
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <Users className="size-3" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              title={s.departmentWithSubs}
              onClick={() => onToggle(deptSubsToken, node.name)}
              className={cn(
                'flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors',
                subsSelected
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <FolderTree className="size-3" strokeWidth={1.75} />
            </button>
          </div>
        </div>
        {isOpen ? (
          <div>
            {members.map((u) => {
              const tok: ActorToken = { kind: 'user', id: u.id };
              const active = selectedKeys.has(actorTokenKey(tok));
              return (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => onToggle(tok, u.displayName)}
                  style={{ paddingLeft: `${(depth + 1) * 14 + 22}px` }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md py-1 pr-2 text-left text-sm transition-colors hover:bg-accent/60',
                    active && 'bg-accent font-medium text-foreground',
                  )}
                >
                  <PersonAvatar
                    name={u.displayName}
                    avatarUrl={u.avatarUrl}
                    className="size-5 shrink-0"
                  />
                  <span className="min-w-0 flex-1 text-foreground">{u.displayName}</span>
                </button>
              );
            })}
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  };

  return <div className="flex flex-col gap-0.5">{nodes.map((n) => renderNode(n, 0))}</div>;
}
