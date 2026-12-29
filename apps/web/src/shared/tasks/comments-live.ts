import { create } from 'zustand';

import { registerSessionReset } from '../session-reset.js';

/**
 * Живой счётчик общего числа комментариев задачи (#252):
 * `+1` по `chat.message_sent`, `-1` по `chat.message_deleted`, точное значение
 * приходит по `task.comments_counted`. Размер словарей ограничен `MAX_ENTRIES`
 * (FIFO-вытеснение), а при выходе/смене аккаунта состояние очищается через
 * `registerSessionReset` (#2028).
 */
interface CommentsLiveState {
  exact: Record<string, number>;
  delta: Record<string, number>;
  /** Время последнего живого сообщения в чате задачи (мс): поднимает
   *  карточку наверх колонки канбана без лишнего сетевого рефеча (#438). */
  touchedAt: Record<string, number>;
  setExact: (taskId: string, count: number) => void;
  bump: (taskId: string, by: number) => void;
}

/** Уже учтённые сообщения (повторная доставка/свой и чужой сокет). */
const seen = new Set<string>();
const SEEN_MAX = 1000;
const MAX_ENTRIES = 1000;

/** Записывает ключ в словарь с ограничением размера `MAX_ENTRIES` (FIFO-вытеснение старейших). */
function putBounded(
  map: Record<string, number>,
  key: string,
  value: number,
): Record<string, number> {
  if (map[key] === value) return map;
  const next = { ...map, [key]: value };
  const keys = Object.keys(next);
  if (keys.length > MAX_ENTRIES) {
    delete next[keys[0]!];
  }
  return next;
}

export const useCommentsLive = create<CommentsLiveState>((set) => ({
  exact: {},
  delta: {},
  touchedAt: {},
  setExact: (taskId, count) =>
    set((s) => {
      if (s.exact[taskId] === count && !(taskId in s.delta)) return s;
      const delta = { ...s.delta };
      delete delta[taskId];
      return { exact: putBounded(s.exact, taskId, count), delta };
    }),
  bump: (taskId, by) =>
    set((s) => {
      const touchedAt = by > 0 ? putBounded(s.touchedAt, taskId, Date.now()) : s.touchedAt;
      return s.exact[taskId] !== undefined
        ? {
            exact: putBounded(s.exact, taskId, Math.max(0, (s.exact[taskId] ?? 0) + by)),
            touchedAt,
          }
        : { delta: putBounded(s.delta, taskId, (s.delta[taskId] ?? 0) + by), touchedAt };
    }),
}));

/** Сброс живого счётчика комментариев при выходе/смене пользователя и в тестах. */
export function resetCommentsLive(): void {
  seen.clear();
  useCommentsLive.setState({ exact: {}, delta: {}, touchedAt: {} });
}

registerSessionReset(resetCommentsLive);

/** Учесть сообщение один раз (ключ — событие + id сообщения). */
export function bumpCommentsOnce(taskId: string, key: string, by: number): void {
  if (seen.has(key)) return;
  seen.add(key);
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
  useCommentsLive.getState().bump(taskId, by);
}

/** Отображаемое число: точное серверное, иначе база кэша + живая дельта. */
export function displayedComments(
  state: Pick<CommentsLiveState, 'exact' | 'delta'>,
  task: { id: string; commentsCount: number },
): number {
  return state.exact[task.id] ?? Math.max(0, task.commentsCount + (state.delta[task.id] ?? 0));
}

/** Отображаемое число комментариев задачи (сортировка таблиц — по базе
 *  кэша: живая дельта живёт секунду до серверного значения). */
export function useCommentsCount(task: { id: string; commentsCount: number }): number {
  return useCommentsLive((s) => displayedComments(s, task));
}

/** Время последнего живого сообщения по taskId (для подъёма карточки наверх). */
export function useCommentsTouchedAt(): Readonly<Record<string, number>> {
  return useCommentsLive((s) => s.touchedAt);
}
