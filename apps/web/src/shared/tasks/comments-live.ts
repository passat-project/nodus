import { create } from 'zustand';

/**
 * Живой счётчик комментариев задачи (#252, канон счётчика ответов треда):
 * сообщение в беседе задачи даёт +1 сразу по `chat.message_sent` (удаление —
 * −1), точное серверное значение приходит событием `task.comments_counted`
 * (~1 с, пересчёт) и снимает локальную дельту. Кэши досок/списков не
 * трогаются: борд держит свои подгруженные страницы, рефеч на каждое
 * сообщение в чате на сотни строк был бы лишней нагрузкой.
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

export const useCommentsLive = create<CommentsLiveState>((set) => ({
  exact: {},
  delta: {},
  touchedAt: {},
  setExact: (taskId, count) =>
    set((s) => {
      const delta = { ...s.delta };
      delete delta[taskId];
      return { exact: { ...s.exact, [taskId]: count }, delta };
    }),
  bump: (taskId, by) =>
    set((s) => {
      const touchedAt = by > 0 ? { ...s.touchedAt, [taskId]: Date.now() } : s.touchedAt;
      return s.exact[taskId] !== undefined
        ? { exact: { ...s.exact, [taskId]: Math.max(0, (s.exact[taskId] ?? 0) + by) }, touchedAt }
        : { delta: { ...s.delta, [taskId]: (s.delta[taskId] ?? 0) + by }, touchedAt };
    }),
}));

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
