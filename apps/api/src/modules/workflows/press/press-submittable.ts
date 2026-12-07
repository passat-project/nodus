import { pressConfigSchema } from '@nodus/contracts';

/** Минимальная форма открытого раунда сбора для вычисления доступных кнопок актора. */
export interface OpenRoundLike {
  entityId: string;
  transitionId: string;
  config: unknown;
  entries: readonly { userId: string; order: number; state: string }[];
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
