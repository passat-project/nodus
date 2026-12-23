import { Archive, Pin, PinOff, RotateCcw } from 'lucide-react';
import { isFinalState, ui, type ProjectListItem } from '@nodus/contracts';

import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import type { RowMenuItem } from '../../../shared/views/row-menu.js';
import { canEditProject } from './project-edit-rights.js';

/**
 * Сборка контекстного меню строки журнала проектов: базовые действия карточки,
 * личное закрепление («скрепка»), системный архив завершённых проектов и возврат.
 */
export function buildProjectRowMenu(opts: {
  project: ProjectListItem;
  openCard: (ref: { kind: 'project'; id: string }) => void;
  canManageAny: boolean;
  onTogglePin: (project: ProjectListItem) => void;
  onArchive: (project: ProjectListItem) => void;
  onUnarchive: (project: ProjectListItem) => void;
}): RowMenuItem[] {
  const { project, openCard, canManageAny, onTogglePin, onArchive, onUnarchive } = opts;
  const base = makeCardRowMenuItems({ kind: 'project', id: project.id }, openCard);
  const pinned = Boolean(project.isPinned);
  const actions: RowMenuItem[] = [
    {
      id: 'pin',
      icon: pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />,
      label: pinned ? ui.projects.unpinProject : ui.projects.pinProject,
      separatorBefore: true,
      onSelect: () => onTogglePin(project),
    },
  ];
  if (project.archivedAt !== null) {
    if (project.myMembership.manager || canManageAny) {
      actions.push({
        id: 'unarchive',
        icon: <RotateCcw className="size-3.5" />,
        label: ui.projects.statusUnarchive,
        separatorBefore: true,
        onSelect: () => onUnarchive(project),
      });
    }
  } else if (isFinalState(project.stage.systemState) && canEditProject(project, canManageAny)) {
    actions.push({
      id: 'archive',
      icon: <Archive className="size-3.5" />,
      label: ui.projects.statusArchive,
      separatorBefore: true,
      onSelect: () => onArchive(project),
    });
  }
  return [...base, ...actions];
}
