import { useCallback, useEffect, useRef, useState } from 'react';
import type { TaskDetail } from '@nodus/contracts';

import type { ViewerTarget } from '../../../shared/files/viewer-store.js';
import {
  activateTaskTab,
  closeTaskFileTab,
  initialTaskTabs,
  openTaskFileTab,
  type TaskTabId,
  type TaskTabsState,
} from './task-tabs.js';

/** Точечное автозакрытие вкладок удалённых файлов карточки задачи (вкладки чата не трогаем, #495 Р8). */
export function useCloseRemovedTaskAttachmentTabs(
  task: Pick<TaskDetail, 'id' | 'attachments'> | undefined,
  closeFile: (fileId: string) => void,
): void {
  const prevRef = useRef<{ taskId: string; ids: Set<string> }>({
    taskId: '',
    ids: new Set(),
  });
  useEffect(() => {
    if (!task) return;
    const nextIds = new Set((task.attachments ?? []).map((item) => item.fileId));
    if (prevRef.current.taskId === task.id) {
      for (const prevId of prevRef.current.ids) {
        if (!nextIds.has(prevId)) closeFile(prevId);
      }
    }
    prevRef.current = { taskId: task.id, ids: nextIds };
  }, [closeFile, task]);
}

/** Состояние вкладок правой зоны карточки задачи. При переходе к связанной
 *  задаче (замена верхней карточки без ремаунта) вкладки сбрасываются к
 *  «Чату» — вложения принадлежали прежней беседе. */
export function useTaskTabs(taskId: string) {
  const [tabs, setTabs] = useState<TaskTabsState>(initialTaskTabs);
  const [tabsFor, setTabsFor] = useState(taskId);
  if (tabsFor !== taskId) {
    setTabsFor(taskId);
    setTabs(initialTaskTabs());
  }
  const openFile = useCallback((target: ViewerTarget) => {
    setTabs((state) => openTaskFileTab(state, target));
  }, []);
  const closeFile = useCallback((fileId: string) => {
    setTabs((state) => closeTaskFileTab(state, fileId));
  }, []);
  const activateTab = useCallback((tab: TaskTabId) => {
    setTabs((state) => activateTaskTab(state, tab));
  }, []);
  return { tabs, openFile, closeFile, activateTab };
}
