import {
  pressConfigSchema,
  pressEntryResultSchema,
  ui,
  type PressRoundView,
} from '@nodus/contracts';

import { parseForm } from '../workflow/transition-form.js';
import type { PressRoundRow } from './press.repository.js';

/**
 * Строка БД → `PressRoundView` (I4: карточка сразу видит прогресс и права
 * смотрящего). Правила совпадают с моком #434: `total` без снятых, `pressed`
 * только нажавшие, «по очереди» — первый ждущий по порядку.
 */
export function pressRoundViewOf(
  round: PressRoundRow,
  viewerId: string,
  displayNameOf: (userId: string) => string,
  canManage = false,
  avatarUrlOf: (userId: string) => string | null = () => null,
): PressRoundView {
  const config = pressConfigSchema.parse(round.config);
  // Снятые (вручную/при изменении состава задачи) не показываем: их нет ни
  // в списке жмущих, ни в кворуме. Аудит остаётся в журнале/БД (#965).
  const entries = round.entries
    .filter((entry) => entry.state !== 'excluded')
    .map((entry) => ({
      userId: entry.userId,
      displayName: displayNameOf(entry.userId),
      avatarUrl: avatarUrlOf(entry.userId),
      order: entry.order,
      state: entry.state as PressRoundView['entries'][number]['state'],
      pressedAt: entry.pressedAt?.toISOString() ?? null,
      result: entry.result ? pressEntryResultSchema.parse(entry.result) : null,
      returnReason: entry.returnReason,
    }));
  const myEntry = entries.find((entry) => entry.userId === viewerId) ?? null;
  const active = entries;
  const firstWaiting = entries
    .filter((entry) => entry.state === 'waiting' || entry.state === 'returned')
    .sort((a, b) => a.order - b.order)[0];
  const completed = round.completedAt !== null;
  const mineTurn = config.order === 'parallel' || firstWaiting?.userId === viewerId;

  return {
    id: round.id,
    stageId: round.stageId,
    transitionId: round.transitionId,
    transitionName: round.transitionName,
    cycle: round.cycle,
    total: active.length,
    pressed: active.filter((entry) => entry.state === 'pressed').length,
    order: config.order,
    quorum: config.quorum,
    labels: {
      waiting: config.labels?.waiting ?? ui.tasks.press.waiting,
      pressed: config.labels?.pressed ?? ui.tasks.press.submitted,
      withdraw: config.labels?.withdraw ?? ui.tasks.press.withdraw,
    },
    form: parseForm(round.form),
    entries,
    myEntry,
    canSubmit:
      !completed &&
      mineTurn &&
      myEntry !== null &&
      (myEntry.state === 'waiting' || myEntry.state === 'returned'),
    canWithdraw: !completed && myEntry?.state === 'pressed',
    canReturn: canManage && !completed && entries.some((entry) => entry.state === 'pressed'),
    canExclude:
      canManage && !completed && entries.filter((entry) => entry.state !== 'excluded').length > 1,
    completed,
  };
}
