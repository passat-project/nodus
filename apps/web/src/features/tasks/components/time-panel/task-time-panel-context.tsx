import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import type { SourceRect } from '../../../../app/shell/slider-panel.js';

/** Состояние парящей карточки «Учёт времени» внутри левой панели карточки задачи (#1374, #1967). */
export interface TaskTimePanelState {
  open: boolean;
  /** Истина, когда клик по полю времени переключает внешний экран (например, вкладку «Таймер» на мобильном). */
  isExternal: boolean;
  sourceRect: SourceRect | null;
  openFrom: (trigger: HTMLElement | null) => void;
  close: () => void;
}

const TaskTimePanelContext = createContext<TaskTimePanelState | null>(null);

/** Провайдер состояния парящей карточки «Учёт времени» для левой панели задачи (#1374, #1967). */
export function TaskTimePanelProvider({
  children,
  onWillOpen,
  onOpenOverride,
  disabled = false,
}: {
  children: ReactNode;
  /** Колбэк взаимного закрытия соседних парящих панелей (например, «Все результаты», #1848). */
  onWillOpen?: () => void;
  /** Переопределение открытия (на мобильном переводит карточку на вкладку «Таймер» вместо парящей панели, #1967). */
  onOpenOverride?: () => void;
  /** Отключает провайдер (возвращает `null` — `TaskSpentField` откатывается на поповер). */
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sourceRect, setSourceRect] = useState<SourceRect | null>(null);
  const isExternal = Boolean(onOpenOverride);

  const openFrom = useCallback(
    (trigger: HTMLElement | null) => {
      onWillOpen?.();
      if (onOpenOverride) {
        onOpenOverride();
        return;
      }
      if (trigger) {
        const rect = trigger.getBoundingClientRect();
        setSourceRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
      } else {
        setSourceRect(null);
      }
      setOpen(true);
    },
    [onWillOpen, onOpenOverride],
  );

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  const value = useMemo<TaskTimePanelState | null>(
    () => (disabled ? null : { open, isExternal, sourceRect, openFrom, close }),
    [disabled, open, isExternal, sourceRect, openFrom, close],
  );

  return <TaskTimePanelContext.Provider value={value}>{children}</TaskTimePanelContext.Provider>;
}

/** Возвращает управление парящей карточкой «Учёт времени» или `null` вне `TaskCardDataPanel`. */
export function useTaskTimePanel(): TaskTimePanelState | null {
  return useContext(TaskTimePanelContext);
}
