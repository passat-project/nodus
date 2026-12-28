import {
  taskHierarchyStrings,
  type TaskBranch,
  type TaskBranchNode,
  type TaskDetail,
  type TaskRelationKind,
} from '@nodus/contracts';

/** Возвращает человекочитаемую подпись типа связи с учётом направления (`out` / `in`). */
export function relationKindLabel(kind: TaskRelationKind, direction: 'out' | 'in'): string {
  const k = taskHierarchyStrings.relationKinds;
  switch (kind) {
    case 'relates':
      return k.relates;
    case 'blocks':
      return direction === 'out' ? k.blocks : k.blockedBy;
    case 'precedes':
      return direction === 'out' ? k.precedes : k.follows;
    case 'duplicates':
      return direction === 'out' ? k.duplicates : k.duplicatedBy;
  }
}

/** Собирает ID прямых и известных из кэша ветки подзадач/предков (помощник для `excludeIds`). */
export function collectTaskTreeIds(
  root:
    { id: string; children: readonly { id: string; children: readonly unknown[] }[] } | undefined,
  targetId: string,
): { descendants: Set<string>; ancestors: Set<string> } {
  const descendants = new Set<string>();
  const ancestors = new Set<string>();
  if (!root) return { descendants, ancestors };

  type BranchLike = { id: string; children: readonly BranchLike[] };

  const gatherDown = (node: BranchLike) => {
    for (const child of node.children) {
      descendants.add(child.id);
      gatherDown(child);
    }
  };

  const findAndTrace = (node: BranchLike, path: string[]): boolean => {
    if (node.id === targetId) {
      for (const id of path) ancestors.add(id);
      gatherDown(node);
      return true;
    }
    for (const child of node.children) {
      if (findAndTrace(child, [...path, node.id])) return true;
    }
    return false;
  };

  findAndTrace(root as BranchLike, []);
  return { descendants, ancestors };
}

/** Проверяет, запрещена ли смена родителя на уровне самой карточки (закрытая задача или недоступный проект). */
export function canReparentTaskDetail(task: TaskDetail): boolean {
  if (!task.access.canEdit) return false;
  if (task.stage.systemState === 'closed') return false;
  if (task.project?.accessible === false) return false;
  return true;
}

/**
 * Оптимистично перестраивает кэш дерева `TaskBranch` при смене родителя или откреплении (I4, #1965):
 * вырезает поддерево `taskId` из старого родителя и при наличии `nextParentId` в этом же дереве
 * вставляет его в `children` нового родителя. Если узел не найден или переносится сам корень —
 * возвращает исходный объект без мутации.
 */
export function moveNodeInBranch(
  branch: TaskBranch,
  taskId: string,
  nextParentId: string | null,
): TaskBranch {
  if (branch.root.id === taskId) return branch;
  let detached: TaskBranchNode | null = null;

  const detach = (node: TaskBranchNode): TaskBranchNode => {
    let changed = false;
    const nextChildren: TaskBranchNode[] = [];
    for (const child of node.children) {
      if (child.id === taskId) {
        detached = child;
        changed = true;
        continue;
      }
      const updated = detach(child);
      if (updated !== child) changed = true;
      nextChildren.push(updated);
    }
    return changed ? { ...node, children: nextChildren } : node;
  };

  const withoutNode = detach(branch.root);
  if (!detached) return branch;
  const movedNode: TaskBranchNode = detached;

  if (nextParentId === null) {
    return { ...branch, root: withoutNode };
  }

  let attached = false;
  const attach = (node: TaskBranchNode): TaskBranchNode => {
    if (node.id === nextParentId) {
      attached = true;
      return { ...node, children: [...node.children, movedNode] };
    }
    let changed = false;
    const nextChildren = node.children.map((child) => {
      const updated = attach(child);
      if (updated !== child) changed = true;
      return updated;
    });
    return changed ? { ...node, children: nextChildren } : node;
  };

  const nextRoot = attach(withoutNode);
  return attached ? { ...branch, root: nextRoot } : { ...branch, root: withoutNode };
}
