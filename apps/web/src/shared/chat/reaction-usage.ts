import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { useAuthStore } from '../auth-store.js';
import { reactionUsageEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';
import { REACTION_BASE, REACTION_MORE, REACTION_QUICK } from './reaction-presets.js';

/**
 * Личный порядок быстрого ряда реакций (#1082): 👍 закреплён первым, пять
 * остальных мест — по frecency (частота + свежесть; Mozilla, Slack Quick
 * Switcher). Каждая поставленная реакция добавляет очко, старые очки затухают
 * с полураспадом 14 дней — ежедневные любимые держатся, разовые уходят, новая
 * привычка поднимается за несколько дней. Затухание ленивое (при чтении), без
 * таймеров. Пока статистики мало, места добирают стандартные реакции в прежнем
 * порядке; сетка за стрелкой — все остальные, без повторов ряда. Хранение — на
 * устройстве пользователя (ключ на пользователя: общий ПК не смешивает).
 */
export interface ReactionUse {
  score: number;
  /** Момент последнего обновления очков (unix ms). */
  at: number;
}
type Usage = Record<string, ReactionUse>;

const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;
/** Потолок записей на пользователя: слабейшая вытесняется. */
const KEEP = 40;
const ALL: readonly string[] = [...REACTION_QUICK, ...REACTION_MORE];

export function decayedScore(use: ReactionUse, now: number): number {
  return use.score * Math.pow(0.5, Math.max(0, now - use.at) / HALF_LIFE_MS);
}

/** Очко за использование: прежние очки затухают до `now`, плюс единица. */
export function withUse(usage: Usage, emoji: string, now: number): Usage {
  const prev = usage[emoji];
  const next: Usage = {
    ...usage,
    [emoji]: { score: (prev ? decayedScore(prev, now) : 0) + 1, at: now },
  };
  const keys = Object.keys(next);
  if (keys.length <= KEEP) return next;
  const weakest = keys.reduce((a, b) =>
    decayedScore(next[a]!, now) <= decayedScore(next[b]!, now) ? a : b,
  );
  delete next[weakest];
  return next;
}

/** Быстрый ряд и сетка: 👍 первым, затем личные по очкам (равенство — по
 *  порядку пресета), добор стандартными; сетка — остальные по пресету. */
export function rankReactions(usage: Usage, now: number): { quick: string[]; more: string[] } {
  const size = REACTION_QUICK.length;
  const used = ALL.filter((emoji) => emoji !== REACTION_BASE && usage[emoji])
    .sort(
      (a, b) =>
        decayedScore(usage[b]!, now) - decayedScore(usage[a]!, now) ||
        ALL.indexOf(a) - ALL.indexOf(b),
    )
    .slice(0, size - 1);
  const fill = REACTION_QUICK.filter((emoji) => emoji !== REACTION_BASE && !used.includes(emoji));
  const quick = [REACTION_BASE, ...used, ...fill].slice(0, size);
  return { quick, more: ALL.filter((emoji) => !quick.includes(emoji)) };
}

interface ReactionUsageState {
  /** userId → эмодзи → очки. */
  byUser: Record<string, Usage>;
  record: (userId: string, emoji: string, now: number) => void;
}

export const useReactionUsageStore = create<ReactionUsageState>()(
  persist(
    (set) => ({
      byUser: {},
      record: (userId, emoji, now) =>
        set((s) => ({
          byUser: { ...s.byUser, [userId]: withUse(s.byUser[userId] ?? {}, emoji, now) },
        })),
    }),
    {
      name: 'nodus-reaction-usage-v1',
      version: 1,
      partialize: (state) => ({ byUser: state.byUser }),
      merge: zodPersistMerge<ReactionUsageState>(reactionUsageEnvelopeSchema),
    },
  ),
);

/** Пользователь поставил реакцию (снятие не считается). */
export function recordReactionUse(emoji: string, now = Date.now()): void {
  const userId = useAuthStore.getState().user?.id;
  if (userId) useReactionUsageStore.getState().record(userId, emoji, now);
}

/** Порядок для текущего пользователя — снимок на открытие панели: ряд не
 *  перестраивается под курсором, пока панель открыта. */
export function currentReactionRanking(now = Date.now()): { quick: string[]; more: string[] } {
  const userId = useAuthStore.getState().user?.id;
  const usage = userId ? (useReactionUsageStore.getState().byUser[userId] ?? {}) : {};
  return rankReactions(usage, now);
}
