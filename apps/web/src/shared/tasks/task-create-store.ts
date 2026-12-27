import { create } from 'zustand';

import { registerSessionReset } from '../session-reset.js';
import type { TaskCreatePrefill } from './task-create-draft.js';

/**
 * Состояние единого окна создания (#432, Р9): один хост в оболочке и
 * zustand-стор. Любой вход (кнопка «Создать», плюсик колонки, подзадача,
 * «Создать задачу») открывает ОДНО окно с заполнением — вторых форм в приложении
 * нет. Стор в памяти: окно живёт в пределах страницы и закрывается при выходе/
 * смене сессии (#1915).
 */
interface TaskCreateState {
  prefill: TaskCreatePrefill | null;
  open: (prefill?: TaskCreatePrefill) => void;
  close: () => void;
}

export const useTaskCreateStore = create<TaskCreateState>()((set) => ({
  prefill: null,
  open: (prefill = {}) => set({ prefill }),
  close: () => set({ prefill: null }),
}));

/** Открыть окно создания из любого места (без хука). */
export function openTaskCreate(prefill: TaskCreatePrefill = {}): void {
  useTaskCreateStore.getState().open(prefill);
}

export function closeTaskCreate(): void {
  useTaskCreateStore.getState().close();
}

// Сбрасываем открытое окно «Новая задача» при выходе/смене пользователя (#1915).
registerSessionReset(() => {
  useTaskCreateStore.getState().close();
});
