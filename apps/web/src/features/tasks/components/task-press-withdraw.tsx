import { Undo2 } from 'lucide-react';
import { ui, type PressRoundView } from '@nodus/contracts';

import type { ProcessSlotItem } from '../../../shared/workflow/process-button-slot.js';

/** Кнопка «Отозвать отметку» в панели задачи (#965): отдельный элемент, чтобы
 *  она не прятала соседние переходы в стрелку общего слота. */
export function pressWithdrawItem(
  press: PressRoundView,
  running: boolean,
  onWithdraw: () => void,
): ProcessSlotItem {
  const name = press.labels?.withdraw ?? ui.tasks.press.withdraw;
  return {
    id: `${press.transitionId}:withdraw`,
    name,
    icon: <Undo2 className="size-4 shrink-0" strokeWidth={1.75} />,
    running,
    title: name,
    onSelect: onWithdraw,
  };
}

/** Коллективная кнопка — первой в слоте: кольцо прогресса не прячется (#965). */
export function pressFirst<T extends { id: string }>(items: readonly T[], id: string): T[] {
  return [...items.filter((item) => item.id === id), ...items.filter((item) => item.id !== id)];
}

/** Пункт «Отозвать отметку» или null, если отзыв недоступен (#965). */
export function withdrawItemOf(
  press: PressRoundView | null | undefined,
  running: boolean,
  onWithdraw: () => void,
): ProcessSlotItem | null {
  return press?.canWithdraw && press.labels ? pressWithdrawItem(press, running, onWithdraw) : null;
}
