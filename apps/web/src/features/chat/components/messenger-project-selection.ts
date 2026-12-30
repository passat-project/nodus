import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  ui,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

/** Синтетическая строка «Другие задачи и письма» на случай прыжка до загрузки списка проектов (#1510, #1761). */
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
    pinned: true,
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
  /** Истина, когда на мобильном пользователь явно смотрит список проектов без открытой беседы. */
  hasExplicitTarget?: boolean;
}): ProjectMessengerItem | null {
  const {
    selectedProjectId,
    selectedSnapshot,
    targetSpaceId,
    active,
    projectItems,
    isMobile,
    hasExplicitTarget = true,
  } = opts;
  if (selectedProjectId) {
    const found = projectItems.find((p) => p.id === selectedProjectId);
    if (found) return found;
    if (selectedSnapshot && selectedSnapshot.id === selectedProjectId) return selectedSnapshot;
    if (selectedProjectId === NO_PROJECT_SPACE_ID) return makeVirtualNoProjectItem();
  }
  if (targetSpaceId && (!isMobile || hasExplicitTarget)) {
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
 * Управляет выбранным проектом и его снимком на вкладке «Проекты» (#1510, #1619):
 * - фильтрация сайдбара (поиск / «Только непрочитанные») не размонтирует `ProjectSpace`;
 * - на десктопе фиксирует первый авто-выбранный проект, чтобы пересортировка после прочтения
 *   не перебрасывала пользователя в другой проект;
 * - на мобильном поддерживает управляемый `controlledProjectId` (из URL `?project=` для
 *   системной кнопки «Назад») и никогда не «залипает» от прошлых чатов при свайпе
 *   из вкладки «Чаты» во вкладку «Проекты».
 */
export function useMessengerProjectSelection(opts: {
  tab: string;
  conversationId?: string;
  threadRootId: string | null;
  /** Счётчик явных внешних переходов: заставляет вернуть целевой проект даже при том же `conversationId` (#2052). */
  targetNavNonce?: number;
  active: ConversationListItem | null | undefined;
  projectItems: readonly ProjectMessengerItem[];
  projectsLoading: boolean;
  isFiltered: boolean;
  isMobile: boolean;
  /** Начальный проект на десктопе (из `?project=` при снятии `conversationId`, #2052). */
  initialProjectId?: string | null;
  /** Коллбэк ручного выбора проекта на десктопе — очищает устаревший `conversationId` из URL (#2052). */
  onDesktopSelectProject?: (projectId: string) => void;
  /** Управляемый id открытого проекта на мобильном (`/chat?tab=projects&project=...`). */
  controlledProjectId?: string | null;
  /** Коллбэк смены открытого проекта на мобильном (пуш в историю / откат). */
  onControlledProjectChange?: (projectId: string | null) => void;
}) {
  const {
    tab,
    conversationId,
    threadRootId,
    targetNavNonce = 0,
    active,
    projectItems,
    projectsLoading,
    isFiltered,
    isMobile,
    initialProjectId,
    onDesktopSelectProject,
    controlledProjectId,
    onControlledProjectChange,
  } = opts;
  const isControlled = controlledProjectId !== undefined;
  const [localProjectId, setLocalProjectId] = useState<string | null>(
    () => initialProjectId ?? null,
  );
  const [selectedSnapshot, setSelectedSnapshot] = useState<ProjectMessengerItem | null>(null);

  const selectedProjectId = isControlled ? controlledProjectId : localProjectId;

  const targetSpaceId = useMemo(
    () => resolveTargetSpaceId(active, projectItems, projectsLoading, isFiltered),
    [active, isFiltered, projectItems, projectsLoading],
  );

  // На мобильном уход с вкладки «Проекты» очищает локально выбранный проект, чтобы повторный
  // свайп из «Чатов» в «Проекты» всегда открывал список проектов, а не старую ленту (#1619).
  const prevTabRef = useRef(tab);
  useEffect(() => {
    if (prevTabRef.current !== tab) {
      prevTabRef.current = tab;
      if (isMobile && tab !== 'projects') {
        setLocalProjectId(null);
        setSelectedSnapshot(null);
      }
    }
  }, [isMobile, tab]);

  const lastNavTargetRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!conversationId) {
      lastNavTargetRef.current = undefined;
      return;
    }
    if (!targetSpaceId) return;
    // На мобильном обычные беседы на вкладке «Чаты» не должны выставлять проект впрок (#1619).
    if (isMobile && tab !== 'projects') return;
    if (isFiltered && lastNavTargetRef.current && targetNavNonce === 0) return;
    const navKey = `${conversationId}:${threadRootId ?? ''}:${targetNavNonce}`;
    if (lastNavTargetRef.current === navKey || projectsLoading) return;
    lastNavTargetRef.current = navKey;
    if (!isControlled) setLocalProjectId(targetSpaceId);
  }, [
    conversationId,
    isControlled,
    isFiltered,
    isMobile,
    projectsLoading,
    tab,
    targetNavNonce,
    targetSpaceId,
    threadRootId,
  ]);

  const activeProject = useMemo(
    () =>
      resolveActiveProject({
        selectedProjectId,
        selectedSnapshot,
        targetSpaceId,
        active,
        projectItems,
        isMobile,
        hasExplicitTarget: Boolean(conversationId),
      }),
    [
      active,
      conversationId,
      isMobile,
      projectItems,
      selectedProjectId,
      selectedSnapshot,
      targetSpaceId,
    ],
  );

  useEffect(() => {
    if (
      !isMobile &&
      tab === 'projects' &&
      !selectedProjectId &&
      !targetSpaceId &&
      projectItems[0]
    ) {
      setLocalProjectId(projectItems[0].id);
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
      setSelectedSnapshot(project);
      if (isControlled) {
        onControlledProjectChange?.(project.id);
      } else {
        setLocalProjectId(project.id);
        onDesktopSelectProject?.(project.id);
      }
    },
    clearSelection: () => {
      setSelectedSnapshot(null);
      if (isControlled) {
        onControlledProjectChange?.(null);
      } else {
        setLocalProjectId(null);
      }
    },
    clearSnapshotOnly: () => {
      setSelectedSnapshot(null);
      if (!isControlled) setLocalProjectId(null);
    },
  };
}
