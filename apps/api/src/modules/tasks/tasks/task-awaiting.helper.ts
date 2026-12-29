import type {
  PressRoundView,
  TaskAwaitingEntryState,
  TaskAwaitingMode,
  TaskAwaitingSummary,
  UserRef,
} from '@nodus/contracts';

import type { OpenRoundAwaitingBatchItem } from '../../workflows/press/workflow-press.port.js';

/** Входные данные для вычисления сводки ожидающих решения `TaskAwaitingSummary` (#2018). */
export interface BuildTaskAwaitingInput {
  systemState: string;
  stageId: string;
  actionHolderUserIds: readonly string[];
  pressRound?: OpenRoundAwaitingBatchItem | null;
  refs: ReadonlyMap<string, UserRef>;
}

/**
 * Единая чистая сборка `TaskAwaitingSummary` для списка, карточки и фильтров (#2018, Р7):
 * 1. Закрытая задача (`systemState === 'closed'`) всегда возвращает `null`.
 * 2. Открытый `PressRound` текущей стадии `stageId` с ≥ 1 активной записью среди живых `refs`
 *    даёт точный режим (`sequential | all | any | count`), `required/pressed/total` и статусы
 *    участников (`pressed | waiting | queued`); никогда не возвращает `total: 0`.
 * 3. Иначе берутся живые держатели `task_action_holders`: 1 человек → `single`, ≥ 2 → `any`.
 * 4. При отсутствии живых ожидающих → `null`.
 */
export function buildTaskAwaiting(input: BuildTaskAwaitingInput): TaskAwaitingSummary | null {
  if (input.systemState === 'closed') return null;

  const round =
    input.pressRound && input.pressRound.stageId === input.stageId ? input.pressRound : null;
  if (round) {
    const active = round.entries
      .filter((entry) => entry.state !== 'excluded' && input.refs.has(entry.userId))
      .sort((a, b) => a.order - b.order);

    if (active.length > 0) {
      const mode: TaskAwaitingMode =
        round.order === 'sequential' ? 'sequential' : round.quorum.kind;
      const total = active.length;
      const pressed = active.filter((entry) => entry.state === 'pressed').length;
      const required =
        mode === 'any'
          ? 1
          : mode === 'count'
            ? Math.min(total, Math.max(1, round.quorum.min ?? 1))
            : total;

      let firstWaitingAssigned = false;
      const members = active.map((entry) => {
        let state: TaskAwaitingEntryState;
        if (entry.state === 'pressed') {
          state = 'pressed';
        } else if (mode === 'sequential') {
          if (!firstWaitingAssigned) {
            firstWaitingAssigned = true;
            state = 'waiting';
          } else {
            state = 'queued';
          }
        } else {
          state = 'waiting';
        }
        return {
          user: input.refs.get(entry.userId)!,
          state,
        };
      });

      return {
        mode,
        required,
        pressed,
        total,
        label: round.transitionName ? round.transitionName : null,
        members,
      };
    }
  }

  const uniqueHolders: UserRef[] = [];
  const seen = new Set<string>();
  for (const userId of input.actionHolderUserIds) {
    if (seen.has(userId)) continue;
    const ref = input.refs.get(userId);
    if (!ref) continue;
    seen.add(userId);
    uniqueHolders.push(ref);
  }
  if (uniqueHolders.length === 0) return null;

  return {
    mode: uniqueHolders.length === 1 ? 'single' : 'any',
    required: 1,
    pressed: 0,
    total: uniqueHolders.length,
    label: null,
    members: uniqueHolders.map((user) => ({ user, state: 'waiting' as const })),
  };
}

/** Адаптирует уже загруженный `PressRoundView` карточки в форму `OpenRoundAwaitingBatchItem`. */
export function pressViewToAwaitingRound(
  view: PressRoundView | null | undefined,
): OpenRoundAwaitingBatchItem | null {
  if (!view || view.completed) return null;
  return {
    stageId: view.stageId,
    transitionName: view.transitionName,
    order: view.order,
    quorum: view.quorum,
    entries: view.entries.map((entry) => ({
      userId: entry.userId,
      order: entry.order,
      state: entry.state,
    })),
  };
}
