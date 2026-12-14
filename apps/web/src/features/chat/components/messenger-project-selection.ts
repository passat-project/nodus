import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  ui,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

/** Синтетическая строка «Без проекта» на случай прыжка до загрузки списка проектов (#1510). */
export function makeVirtualNoProjectItem(): ProjectMessengerItem {
  return {
    id: NO_PROJECT_SPACE_ID,
    virtual: 'no_project',
    name: ui.chat.projectSpace.noProjectTitle,
    code: null,
    color: 'blue',
    closed: false,
    hasFolders: false,
    hasLetters: true,
    membersCount: 0,
    pinned: false,
    muted: false,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    lastActivityAt: null,
    lastPreview: null,
  };
}

/** Определяет идентификатор пространства (проекта или `no-project`) для внешней навигации. */
export function resolveTargetSpaceId(
  active: ConversationListItem | null | undefined,
  projectItems: readonly ProjectMessengerItem[],
  projectsLoading: boolean,
  isFiltered = false,
): string | null {
  if (!active) return null;
  if (active.type === 'task' || active.type === 'letter') {
    if (active.project && projectItems.some((p) => p.id === active.project?.id)) {
      return active.project.id;
    }
    if (active.project && (projectsLoading || isFiltered)) return active.project.id;
    return NO_PROJECT_SPACE_ID;
  }
  return active.project?.id ?? null;
}

/** Выбирает активный объект `ProjectMessengerItem` для правой области `ProjectSpace`. */
export function resolveActiveProject(opts: {
  selectedProjectId: string | null;
  selectedSnapshot?: ProjectMessengerItem | null;
  targetSpaceId: string | null;
  active: ConversationListItem | null | undefined;
  projectItems: readonly ProjectMessengerItem[];
  isMobile: boolean;
}): ProjectMessengerItem | null {
  const { selectedProjectId, selectedSnapshot, targetSpaceId, active, projectItems, isMobile } =
    opts;
  if (selectedProjectId) {
    const found = projectItems.find((p) => p.id === selectedProjectId);
    if (found) return found;
    if (selectedSnapshot && selectedSnapshot.id === selectedProjectId) return selectedSnapshot;
    if (selectedProjectId === NO_PROJECT_SPACE_ID) return makeVirtualNoProjectItem();
  }
  if (targetSpaceId) {
    const byTarget = projectItems.find((p) => p.id === targetSpaceId);
    if (byTarget) return byTarget;
    if (targetSpaceId === NO_PROJECT_SPACE_ID) return makeVirtualNoProjectItem();
    if (active?.project && (!selectedProjectId || selectedProjectId === active.project.id)) {
      return {
        id: active.project.id,
        name: active.project.name,
        code: active.project.code ?? null,
        color: active.project.color,
        closed: false,
        hasFolders: active.type === 'project_node' || Boolean(active.node),
        pinned: false,
        muted: false,
        unread: { ...EMPTY_UNREAD_BUCKETS },
        lastActivityAt: null,
        lastPreview: null,
      };
    }
  }
  return isMobile ? null : (projectItems[0] ?? null);
}

/**
 * Управляет выбранным проектом и его снимком на вкладке «Проекты» (#1510):
 * - фильтрация сайдбара (поиск / «Только непрочитанные») не размонтирует `ProjectSpace`;
 * - на десктопе фиксирует первый авто-выбранный проект, чтобы пересортировка после прочтения
 *   не перебрасывала пользователя в другой проект;
 * - поддерживает внешние deep-link переходы и сброс на мобильной кнопке «Назад».
 */
export function useMessengerProjectSelection(opts: {
  tab: string;
  conversationId?: string;
  threadRootId: string | null;
  active: ConversationListItem | null | undefined;
  projectItems: readonly ProjectMessengerItem[];
  projectsLoading: boolean;
  isFiltered: boolean;
  isMobile: boolean;
}) {
  const {
    tab,
    conversationId,
    threadRootId,
    active,
    projectItems,
    projectsLoading,
    isFiltered,
    isMobile,
  } = opts;
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedSnapshot, setSelectedSnapshot] = useState<ProjectMessengerItem | null>(null);

  const targetSpaceId = useMemo(
    () => resolveTargetSpaceId(active, projectItems, projectsLoading, isFiltered),
    [active, isFiltered, projectItems, projectsLoading],
  );

  const lastNavTargetRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!conversationId || !targetSpaceId) return;
    if (isFiltered && lastNavTargetRef.current) return;
    const navKey = `${conversationId}:${threadRootId ?? ''}`;
    if (lastNavTargetRef.current === navKey || projectsLoading) return;
    lastNavTargetRef.current = navKey;
    setSelectedProjectId(targetSpaceId);
  }, [conversationId, isFiltered, projectsLoading, targetSpaceId, threadRootId]);

  const activeProject = useMemo(
    () =>
      resolveActiveProject({
        selectedProjectId,
        selectedSnapshot,
        targetSpaceId,
        active,
        projectItems,
        isMobile,
      }),
    [active, isMobile, projectItems, selectedProjectId, selectedSnapshot, targetSpaceId],
  );

  useEffect(() => {
    if (
      !isMobile &&
      tab === 'projects' &&
      !selectedProjectId &&
      !targetSpaceId &&
      projectItems[0]
    ) {
      setSelectedProjectId(projectItems[0].id);
      setSelectedSnapshot(projectItems[0]);
      return;
    }
    if (!selectedProjectId) return;
    const fresh = projectItems.find((p) => p.id === selectedProjectId);
    if (fresh) setSelectedSnapshot(fresh);
  }, [isMobile, projectItems, selectedProjectId, tab, targetSpaceId]);

  return {
    activeProject,
    targetSpaceId,
    selectProject: (project: ProjectMessengerItem) => {
      setSelectedProjectId(project.id);
      setSelectedSnapshot(project);
    },
    clearSelection: () => {
      setSelectedProjectId(null);
      setSelectedSnapshot(null);
    },
  };
}
