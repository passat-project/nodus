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
