import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import type { SourceRect } from '../../../../app/shell/slider-panel.js';

/** Состояние парящей карточки «Учёт времени» внутри левой панели карточки задачи (#1374). */
export interface TaskTimePanelState {
  open: boolean;
  sourceRect: SourceRect | null;
  openFrom: (trigger: HTMLElement | null) => void;
  close: () => void;
}

const TaskTimePanelContext = createContext<TaskTimePanelState | null>(null);

/** Провайдер состояния парящей карточки «Учёт времени» для левой панели задачи (#1374). */
export function TaskTimePanelProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [sourceRect, setSourceRect] = useState<SourceRect | null>(null);

  const openFrom = useCallback((trigger: HTMLElement | null) => {
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      setSourceRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
    } else {
      setSourceRect(null);
    }
    setOpen(true);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  const value = useMemo(
    () => ({ open, sourceRect, openFrom, close }),
    [open, sourceRect, openFrom, close],
  );

  return <TaskTimePanelContext.Provider value={value}>{children}</TaskTimePanelContext.Provider>;
}

/** Возвращает управление парящей карточкой «Учёт времени» или `null` вне `TaskCardDataPanel`. */
export function useTaskTimePanel(): TaskTimePanelState | null {
  return useContext(TaskTimePanelContext);
}
