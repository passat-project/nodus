import { pressConfigSchema, type PressEntryState } from '@nodus/contracts';

/** Минимальная форма открытого раунда сбора для вычисления доступных кнопок актора. */
export interface OpenRoundLike {
  entityId: string;
  stageId?: string;
  transitionId: string;
  transitionName?: string;
  config: unknown;
  entries: readonly { userId: string; order: number; state: string }[];
}

/** Сводка открытого раунда сбора отметок текущей стадии для карточки канбана (#1360). */
export interface OpenRoundSummary {
  stageId: string;
  transitionId: string;
  transitionName: string;
  pressed: number;
  total: number;
  canSubmit: boolean;
  myState: PressEntryState | null;
}

/**
 * Проверяет, является ли актор действующим участником раунда сбора
 * (`waiting | pressed | returned`) для условия `press_participant` (#464, #1440).
 */
export function isActivePressParticipant(
  round: Pick<OpenRoundLike, 'entries'> | null | undefined,
  actorId: string,
): boolean {
  if (!round) return false;
  return round.entries.some(
    (entry) =>
      entry.userId === actorId &&
      (entry.state === 'waiting' || entry.state === 'pressed' || entry.state === 'returned'),
  );
}

/**
 * Вычисляет множество id коллективных кнопок, которые актор вправе нажать прямо
 * сейчас в указанном открытом раунде (учитывает `order === 'sequential'`, #434/#PERF-01).
 */
export function submittableIdsOfRound(
  round: OpenRoundLike | null | undefined,
  actorId: string,
): Set<string> {
  if (!round) return new Set();
  const config = pressConfigSchema.parse(round.config);
  const entry = round.entries.find((item) => item.userId === actorId);
  if (!entry || (entry.state !== 'waiting' && entry.state !== 'returned')) return new Set();
  if (config.order === 'sequential') {
    const firstWaiting = round.entries
      .filter((item) => item.state === 'waiting' || item.state === 'returned')
      .sort((a, b) => a.order - b.order)[0];
    if (firstWaiting?.userId !== actorId) return new Set();
  }
  return new Set([round.transitionId]);
}

/**
 * Считает компактную сводку открытого раунда (прогресс `pressed`/`total`,
 * статус текущего пользователя и доступность нажатия) по тем же правилам,
 * что и `pressRoundViewOf` в карточке задачи (#1360).
 */
export function openRoundSummaryOf(
  round: (OpenRoundLike & { stageId: string; transitionName: string }) | null | undefined,
  actorId: string,
): OpenRoundSummary | null {
  if (!round) return null;
  const active = round.entries.filter((item) => item.state !== 'excluded');
  if (active.length === 0) return null;
  const myRaw = round.entries.find((item) => item.userId === actorId) ?? null;
  const canSubmit = submittableIdsOfRound(round, actorId).has(round.transitionId);
  return {
    stageId: round.stageId,
    transitionId: round.transitionId,
    transitionName: round.transitionName,
    pressed: active.filter((item) => item.state === 'pressed').length,
    total: active.length,
    canSubmit,
    myState: (myRaw?.state as PressEntryState | undefined) ?? null,
  };
}
