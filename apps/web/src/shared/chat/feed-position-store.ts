import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { feedPositionsEnvelopeSchema, zodPersistMerge } from '../lib/persist-zod.js';

/**
 * Место чтения ленты (#1135, модель Telegram Desktop: `scrollTopItem` +
 * `scrollTopOffset` на беседу): сообщение у верхнего края экрана и его
 * смещение от края. Пишет лента при прокрутке/уходе, читает решение об якоре
 * открытия (open-anchor.ts): вернулся в беседу, закрыл Nodus, ушёл по ссылке
 * — лента открывается там, где чтение остановилось.
 *
 * Персист по пользователю (userId → scope ленты → место): на общем ПК место
 * одного сотрудника не всплывёт другому. Живёт FEED_POSITION_TTL_MS: старше
 * — место считается забытым, беседа открывается как обычно.
 */

export interface FeedPosition {
  messageId: string;
  /** seq сообщения: граница догрузки после перезапуска (кэш пуст) и запасная
   *  цель, если само сообщение удалено. */
  seq: number;
  /** Верх ряда от верхнего края экрана, px (обычно <= 0). */
  offset: number;
  /** Момент записи (ms). */
  at: number;
}

/** Срок жизни места чтения: неделя — «ушёл на обед» и «закрыл Nodus» точно
 *  переживает, залежавшееся место не удивляет при открытии. */
export const FEED_POSITION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Сколько бесед помнить на пользователя (самые свежие). */
const MAX_SCOPES_PER_USER = 80;

interface FeedPositionState {
  /** Место одной ленты после rehydrate может быть null (битая запись —
   *  zod-граница): чтение его не видит, следующая запись вычищает. */
  byUser: Record<string, Record<string, FeedPosition | null>>;
  save: (userId: string, scope: string, position: Omit<FeedPosition, 'at'>) => void;
  clear: (userId: string, scope: string) => void;
}

/** Прежние места пользователя: битые записи вычищаются, остаются самые свежие
 *  `limit` по времени записи — новое место всегда входит в лимит. */
function kept(
  scopes: Record<string, FeedPosition | null>,
  limit: number,
): Record<string, FeedPosition | null> {
  const entries = Object.entries(scopes).filter(([, position]) => position !== null);
  if (entries.length <= limit) return scopes;
  entries.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0));
  return Object.fromEntries(entries.slice(0, limit));
}

export const useFeedPositionStore = create<FeedPositionState>()(
  persist(
    (set) => ({
      byUser: {},
      save: (userId, scope, position) =>
        set((state) => {
          const scopes = state.byUser[userId] ?? {};
          return {
            byUser: {
              ...state.byUser,
              [userId]: {
                ...kept(scopes, MAX_SCOPES_PER_USER - 1),
                [scope]: { ...position, at: Date.now() },
              },
            },
          };
        }),
      clear: (userId, scope) =>
        set((state) => {
          const scopes = state.byUser[userId];
          if (!scopes || !(scope in scopes)) return state;
          const next = { ...scopes };
          delete next[scope];
          return { byUser: { ...state.byUser, [userId]: next } };
        }),
    }),
    {
      name: 'nodus-feed-positions-v1',
      version: 1,
      merge: zodPersistMerge<FeedPositionState>(feedPositionsEnvelopeSchema),
      partialize: (state) => ({ byUser: state.byUser }),
    },
  ),
);

/** Место чтения ленты, пока не протухло; нет пользователя/места — null. */
export function feedPositionFor(
  userId: string | undefined,
  scope: string,
  now: number = Date.now(),
): FeedPosition | null {
  if (!userId) return null;
  const position = useFeedPositionStore.getState().byUser[userId]?.[scope] ?? null;
  if (!position || now - position.at > FEED_POSITION_TTL_MS) return null;
  return position;
}
