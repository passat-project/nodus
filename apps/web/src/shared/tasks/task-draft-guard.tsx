import { createContext, useContext, useEffect } from 'react';

/** Реестр несохранённых черновиков открытой карточки задачи (`TaskTitle`,
 *  `TaskDescription`, `TaskResultFloatingCard`): позволяет `TaskEntry`
 *  перехватить закрытие слайдера (`×`, оверлей, `Esc`) через `closeGuard`. */
export interface TaskDraftGuardApi {
  /** Помечает или снимает флаг несохранённого черновика по ключу источника. */
  setDirty: (key: string, dirty: boolean) => void;
}

const TaskDraftGuardContext = createContext<TaskDraftGuardApi | null>(null);

/** Провайдер реестра несохранённых черновиков для `SliderPanel` задачи. */
export const TaskDraftGuardProvider = TaskDraftGuardContext.Provider;

/** Регистрирует состояние черновика в ближайшем `TaskDraftGuardProvider`
 *  и гарантированно очищает его при размонтировании компонента. */
export function useTaskDraftDirty(key: string, dirty: boolean): void {
  const guard = useContext(TaskDraftGuardContext);
  useEffect(() => {
    if (!guard) return;
    guard.setDirty(key, dirty);
    return () => {
      guard.setDirty(key, false);
    };
  }, [guard, key, dirty]);
}
