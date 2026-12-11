import type { LetterBox } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useLetterCounters } from '../../../shared/api/letters-counters.js';
import { JournalCounterToggles } from '../../../shared/views/journal-counter-toggles.js';
import type { FilterState } from '../../../shared/views/list-filters.js';

/**
 * Взаимоисключающие быстрые переключатели в шапке журналов писем (#1416):
 * - Входящие: «Требует внимания» (`preset=action_required`) и «Просрочено» (`preset=overdue`);
 * - Исходящие: «Требует внимания» (`preset=action_required`);
 * - Новые: вся вкладка и есть очередь канцелярии, переключатели не нужны.
 */
export function LettersCounterToggles({
  box,
  filters,
  onSetPreset,
}: {
  box: LetterBox;
  filters: FilterState;
  onSetPreset: (preset: string | undefined) => void;
}) {
  const { data: counters } = useLetterCounters();
  if (box === 'new') return null;

  const attentionActive = filters.preset === 'action_required';
  const overdueActive = filters.preset === 'overdue';
  const attentionCount =
    box === 'incoming'
      ? (counters?.incomingActionRequired ?? 0)
      : (counters?.outgoingActionRequired ?? 0);
  const attentionImportant =
    box === 'incoming'
      ? (counters?.incomingBuckets.important ?? 0)
      : (counters?.outgoingBuckets.important ?? 0);

  return (
    <JournalCounterToggles
      attention={{
        count: attentionCount,
        active: attentionActive,
        label: ui.tasks.summaryAttention,
        tone: attentionImportant > 0 ? 'danger' : 'muted',
        onToggle: () => onSetPreset(attentionActive ? undefined : 'action_required'),
      }}
      overdue={
        box === 'incoming'
          ? {
              count: counters?.overdue ?? 0,
              active: overdueActive,
              label: ui.tasks.summaryOverdue,
              tone: 'danger',
              onToggle: () => onSetPreset(overdueActive ? undefined : 'overdue'),
            }
          : undefined
      }
    />
  );
}
