import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TaskResult } from '@nodus/contracts';

import type { SourceRect } from '../../../../app/shell/slider-panel.js';

/** Режим открытой парящей панели результатов задачи (#1848). */
export type TaskResultPanelMode =
  | { kind: 'list' }
  | { kind: 'create'; returnToList?: boolean }
  | { kind: 'edit'; result: TaskResult; returnToList?: boolean };

/** Состояние парящей панели «Все результаты» / «Добавить результат» поверх левой колонки карточки. */
export interface TaskResultPanelState {
  mode: TaskResultPanelMode | null;
  open: boolean;
  expanded: boolean;
  sourceRect: SourceRect | null;
  openList: (trigger: HTMLElement | null) => void;
  openCreate: (trigger: HTMLElement | null, opts?: { returnToList?: boolean }) => void;
  openEdit: (
    result: TaskResult,
    trigger: HTMLElement | null,
    opts?: { returnToList?: boolean },
  ) => void;
  setMode: (mode: TaskResultPanelMode | null) => void;
  toggleExpanded: () => void;
  close: () => void;
}

const TaskResultPanelContext = createContext<TaskResultPanelState | null>(null);

/** Снимает экранный прямоугольник элемента-триггера для FLIP-анимации открытия панели. */
function captureRect(trigger: HTMLElement | null): SourceRect | null {
  if (!trigger) return null;
  const rect = trigger.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/** Провайдер парящей панели результатов для левой колонки карточки задачи (#1848). */
export function TaskResultPanelProvider({
  children,
  onWillOpen,
}: {
  children: ReactNode;
  /** Колбэк взаимного закрытия соседних парящих панелей (например, «Учёт времени»). */
  onWillOpen?: () => void;
}) {
  const [mode, setMode] = useState<TaskResultPanelMode | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [sourceRect, setSourceRect] = useState<SourceRect | null>(null);

  const openList = useCallback(
    (trigger: HTMLElement | null) => {
      onWillOpen?.();
      setSourceRect(captureRect(trigger));
      setMode({ kind: 'list' });
    },
    [onWillOpen],
  );

  const openCreate = useCallback(
    (trigger: HTMLElement | null, opts?: { returnToList?: boolean }) => {
      onWillOpen?.();
      if (!opts?.returnToList && trigger) setSourceRect(captureRect(trigger));
      setMode({ kind: 'create', returnToList: opts?.returnToList });
    },
    [onWillOpen],
  );

  const openEdit = useCallback(
    (result: TaskResult, trigger: HTMLElement | null, opts?: { returnToList?: boolean }) => {
      onWillOpen?.();
      if (!opts?.returnToList && trigger) setSourceRect(captureRect(trigger));
      setMode({ kind: 'edit', result, returnToList: opts?.returnToList });
    },
    [onWillOpen],
  );

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const close = useCallback(() => {
    setMode(null);
    setExpanded(false);
  }, []);

  const value = useMemo<TaskResultPanelState>(
    () => ({
      mode,
      open: mode !== null,
      expanded,
      sourceRect,
      openList,
      openCreate,
      openEdit,
      setMode,
      toggleExpanded,
      close,
    }),
    [mode, expanded, sourceRect, openList, openCreate, openEdit, toggleExpanded, close],
  );

  return (
    <TaskResultPanelContext.Provider value={value}>{children}</TaskResultPanelContext.Provider>
  );
}

/** Возвращает управление парящей панелью результатов или `null` вне `TaskCardDataPanel`. */
export function useTaskResultPanel(): TaskResultPanelState | null {
  return useContext(TaskResultPanelContext);
}
