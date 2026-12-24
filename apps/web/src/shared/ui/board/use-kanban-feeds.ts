import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { useQueries } from '@tanstack/react-query';
import type { Paginated, TaskListItem, TaskStage } from '@nodus/contracts';
import { PAGINATION_MAX_LIMIT, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../api-client.js';
import { boardMoveSettledAt } from '../../api/task-invalidate.js';
import { consumeTaskItems } from '../../api/task-overlay.js';
import type { BoardAxis } from '../../lib/board/kanban-board.js';
import { kanbanColumnKey } from '../../lib/board/kanban-column-key.js';
import { mergeRefreshedColumns } from '../../lib/board/kanban-merge.js';

interface UseKanbanFeedsParams {
  /** Ось доски: по ней определяется колонка карточки при точечной пересборке. */
  axis: BoardAxis;
  /** Колонки доски в порядке отображения. */
  stageList: TaskStage[];
  /** Ключ доски (см. UseKanbanBoardParams.queryKey); колонка — `kanbanColumnKey`. */
  queryKey: readonly unknown[];
  /** URL фида колонки: `limit` — сколько карточек запросить (первая страница
   *  и перезапрос после WS-события — на всю загруженную глубину, #330).
   *  Возврат `null` — пустая системная колонка без стадий (запрос не шлётся). */
  feedUrl: (stageId: string, cursor: string | null, limit: number) => string | null;
  /** Размер страницы фида (sentinel-догрузка следующих страниц). */
  feedLimit: number;
  /** Доска занята — drag или перенос в полёте: свежие страницы не применяются. */
  lockRef: RefObject<boolean>;
  /** Счётчик снятий замка: отложенные страницы применяются из кэша, без запроса. */
  lockTick: number;
  /** Текущий борд: по нему считается загруженная глубина колонки (#330). */
  boardRef: RefObject<TaskListItem[] | null>;
  /** Сеттер борда движка (фиды наполняют его, dnd — переставляет). */
  setBoard: Dispatch<SetStateAction<TaskListItem[] | null>>;
}

/**
 * Фиды колонок канбана (часть движка use-kanban-board): первая страница
 * КАЖДОЙ колонки — свой запрос React Query (#322), курсоры и sentinel-догрузка
 * следующих страниц с обработкой ошибок. Префикс доски (мутации —
 * tasksKeys.kanbanAll) перезапрашивает все колонки, WS-событие задачи —
 * только затронутые (`shared/socket/task-invalidation.ts`): одна карточка
 * у коллеги = 1–2 запроса, а не по запросу на каждую колонку. Пересборка
 * точечная: обновлённые колонки заменяются, догрузки остальных живут.
 *
 * Колонка перезапрашивается на ВСЮ загруженную глубину (#330): свежая первая
 * страница выбрасывала догруженный sentinel-ом хвост — колонка становилась
 * короче, прокрутка прыгала вверх, а переименования/удаления карточек хвоста
 * не доезжали до UI. `limit` = сколько уже загружено (≤ 100), ответ заменяет
 * колонку целиком; курсор — из ответа, дальше работает sentinel.
 *
 * Замок доски (#1051): пока идёт drag или летит мутация переноса, свежие
 * страницы НЕ применяются. Прежде страница, пришедшая между дропом и ответом
 * сервера, возвращала карточку в прежнюю колонку, а ответ переноса ставил её
 * на место — «перенос откатывается и повторяется». После снятия замка
 * отложенные страницы применяются из кэша; страница, пришедшая раньше ответа
 * последнего переноса, не применяется вовсе — она могла застать задачу в
 * прежней колонке (её колонку доска перезапрашивает в момент ответа).
 */
export function useKanbanFeeds({
  axis,
  stageList,
  queryKey,
  feedUrl,
  feedLimit,
  lockRef,
  lockTick,
  boardRef,
  setBoard,
}: UseKanbanFeedsParams) {
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [loadingMore, setLoadingMore] = useState<Record<string, boolean>>({});
  const cursorsRef = useRef<Record<string, string | null>>({});
  const loadingMoreRef = useRef<Record<string, boolean>>({});
  /** Колонки, чья догрузка упала (анти-шквал повторов sentinel-а). */
  const failedRef = useRef<Record<string, boolean>>({});
  // feedUrl потребители передают инлайн-стрелкой (новая на рендер): через
  // ref loadMore сохраняет стабильную идентичность (см. ниже).
  const feedUrlRef = useRef(feedUrl);
  feedUrlRef.current = feedUrl;
  const axisRef = useRef(axis);
  axisRef.current = axis;

  // Подпись доски: ключ запроса + набор колонок (смена режима в «Все типы»
  // сохраняет id системных колонок, но меняет queryKey — оба должны быть в подписи).
  const stageSignature = stageList.map((s) => s.id).join('|');
  const queryKeySignature = JSON.stringify(queryKey);
  const boardSignature = `${queryKeySignature}::${stageSignature}`;
  const boardSignatureRef = useRef(boardSignature);
  boardSignatureRef.current = boardSignature;
  /** Эпоха сессии доски: инкрементируется при смене доски/полной пересборке, чтобы отбросить устаревший `loadMore`. */
  const sessionEpochRef = useRef(0);
  /** Активные контроллеры отмены сетевых догрузок `loadMore` (отменяются при смене фильтра/режима и unmount). */
  const loadMoreControllersRef = useRef(new Set<AbortController>());
  const abortLoadMore = useCallback(() => {
    for (const controller of loadMoreControllersRef.current) controller.abort();
    loadMoreControllersRef.current.clear();
  }, []);
  const stageListRef = useRef(stageList);
  stageListRef.current = stageList;
  /** Подпись доски, данные которой уже применены в `board` (для бесшовного перехода). */
  const [committedSignature, setCommittedSignature] = useState<string | null>(null);

  useEffect(() => {
    abortLoadMore();
    sessionEpochRef.current += 1;
    failedRef.current = {};
    loadingMoreRef.current = {};
    setLoadingMore({});
    return abortLoadMore;
  }, [boardSignature, abortLoadMore]);

  const columns = useQueries({
    queries: stageList.map((s) => ({
      queryKey: kanbanColumnKey(queryKey, s.id),
      queryFn: () => {
        // Перезапрос после WS-события — на всю загруженную глубину колонки
        // (#330): иначе свежая первая страница выбрасывает хвост.
        const loaded = (boardRef.current ?? []).filter(
          (task) => axisRef.current.keyOf(task) === s.id,
        ).length;
        const limit = Math.min(Math.max(feedLimit, loaded), PAGINATION_MAX_LIMIT);
        const url = feedUrlRef.current(s.id, null, limit);
        if (!url) return Promise.resolve<Paginated<TaskListItem>>({ items: [], nextCursor: null });
        return api<Paginated<TaskListItem>>(url);
      },
      staleTime: 30_000,
    })),
  });
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  // Момент получения страницы или ошибки каждой колонки — триггер точечной пересборки.
  const updatedSignature = columns
    .map((c) => `${c.status}:${c.dataUpdatedAt}:${c.errorUpdatedAt}`)
    .join('|');

  /** Применённые версии колонок (dataUpdatedAt или отрицательный errorUpdatedAt) и подпись доски. */
  const appliedRef = useRef<{ signature: string; at: Record<string, number> }>({
    signature: '',
    at: {},
  });

  useEffect(() => {
    // Под замком (drag или перенос в полёте) доска локальная: живая сортировка
    // и оптимистичный перенос. Пришедшие за это время страницы применятся
    // после снятия замка (lockTick) — из кэша, без запроса.
    if (lockRef.current) return;
    const stages = stageListRef.current;
    const current = columnsRef.current;
    // Борд обновляем, когда КАЖДАЯ колонка новой доски завершила первый запрос
    // (получила данные или ошибку — иначе 5xx на одной колонке навсегда
    // заблокирует `synced` и оставит доску в `pointer-events-none opacity-60`).
    if (stages.length === 0 || current.length !== stages.length) return;
    if (current.some((c) => !c.data && !c.isError)) return;
    const applied = appliedRef.current;
    const full = applied.signature !== boardSignature;
    // Первая сборка доски или смена режима/типа: страницы из кэша применяем
    // сразу, даже пока летит фоновый refetch — повторное переключение мгновенно.
    const firstPaint = applied.signature === '';
    const settledAt = boardMoveSettledAt();
    const fresh = new Map<string, TaskListItem[]>();
    const nextCursors: Record<string, string | null> = {};
    const serverItems: TaskListItem[] = [];
    let hadNewError = false;
    stages.forEach((s, i) => {
      const column = current[i];
      if (!column) return;
      if (!column.data) {
        if (!column.isError) return;
        const errVersion = -(column.errorUpdatedAt || 1);
        if (!full && applied.at[s.id] === errVersion) return;
        fresh.set(s.id, []);
        nextCursors[s.id] = null;
        applied.at[s.id] = errVersion;
        hadNewError = true;
        return;
      }
      const version = column.dataUpdatedAt;
      const appliedAt = applied.at[s.id];
      if (!full && appliedAt === version) return;
      // Перезапрос колонки в полёте при том же наборе — ждём свежую страницу.
      if (column.isFetching && !firstPaint && !full) return;
      // Страница пришла раньше ответа последнего переноса и ещё не
      // применялась: могла застать задачу в прежней колонке.
      if (!full && appliedAt !== undefined && version < settledAt) return;
      fresh.set(s.id, column.data.items);
      nextCursors[s.id] = column.data.nextCursor;
      applied.at[s.id] = version;
      // Свежий фид — повод снова пробовать догрузку сбойной колонки.
      delete failedRef.current[s.id];
      // Страница из кэша не новее ответа мутации: записи оверлея снимет
      // только её свежая версия.
      if (!column.isFetching) serverItems.push(...column.data.items);
    });
    if (fresh.size === 0) return;
    if (full) {
      // Полная пересборка новой доски/фильтра отменяет незавершённые догрузки прошлой доски.
      abortLoadMore();
      sessionEpochRef.current += 1;
      failedRef.current = {};
      loadingMoreRef.current = {};
      setLoadingMore({});
      applied.at = Object.fromEntries(
        stages.map((s, i) => {
          const col = current[i]!;
          return [s.id, col.data ? col.dataUpdatedAt : -(col.errorUpdatedAt || 1)];
        }),
      );
    }
    applied.signature = boardSignature;
    setBoard((prev) => mergeRefreshedColumns(full ? [] : (prev ?? []), fresh, axisRef.current));
    const cur = full ? nextCursors : { ...cursorsRef.current, ...nextCursors };
    setCursors(cur);
    cursorsRef.current = cur;
    setCommittedSignature(boardSignature);
    // Строки из свежих страниц — серверные: записи оверлея доски больше не нужны.
    consumeTaskItems(serverItems.map((t) => t.id));
    if (hadNewError) toast.error(ui.common.loadError);
  }, [updatedSignature, boardSignature, lockRef, lockTick, setBoard, abortLoadMore]);

  /** Подгрузка следующей страницы колонки (sentinel в скролл-контейнере).
   *  Стабильная идентичность: уходит в колонки как проп, новая стрелка на
   *  каждый рендер пересоздавала бы IntersectionObserver во время drag. */
  const loadMore = useCallback(
    (stageId: string) => {
      // Пока новая доска не синхронизирована в `board`, старые курсоры не запускают догрузку (W16-27).
      if (appliedRef.current.signature !== boardSignatureRef.current) return;
      const cursor = cursorsRef.current[stageId];
      if (cursor === null || cursor === undefined || loadingMoreRef.current[stageId]) return;
      if (failedRef.current[stageId]) return;
      const url = feedUrlRef.current(stageId, cursor, feedLimit);
      if (!url) return;
      const startedSignature = boardSignatureRef.current;
      const startedEpoch = sessionEpochRef.current;
      const controller = new AbortController();
      loadMoreControllersRef.current.add(controller);
      const isStale = () =>
        controller.signal.aborted ||
        boardSignatureRef.current !== startedSignature ||
        sessionEpochRef.current !== startedEpoch;
      setLoadingMore((prev) => ({ ...prev, [stageId]: true }));
      loadingMoreRef.current = { ...loadingMoreRef.current, [stageId]: true };
      const settle = () => {
        if (isStale()) return;
        setLoadingMore((prev) => ({ ...prev, [stageId]: false }));
        loadingMoreRef.current = { ...loadingMoreRef.current, [stageId]: false };
      };
      api<Paginated<TaskListItem>>(url, { signal: controller.signal }).then(
        (page) => {
          loadMoreControllersRef.current.delete(controller);
          if (isStale()) return;
          // Дедупликация по `Set` ID защищает `SortableContext` от дубликатов ключей
          // при пересечении курсора, WS-обновления или повторов внутри страницы.
          setBoard((prev) => {
            const base = prev ?? [];
            const seen = new Set(base.map((item) => item.id));
            const unique: TaskListItem[] = [];
            for (const item of page.items) {
              if (seen.has(item.id)) continue;
              seen.add(item.id);
              unique.push(item);
            }
            return unique.length > 0 ? [...base, ...unique] : base;
          });
          consumeTaskItems(page.items.map((t) => t.id));
          setCursors((prev) => ({ ...prev, [stageId]: page.nextCursor }));
          cursorsRef.current = { ...cursorsRef.current, [stageId]: page.nextCursor };
          settle();
        },
        () => {
          loadMoreControllersRef.current.delete(controller);
          if (isStale()) return;
          // Ошибка догрузки: флаг сбрасывается (иначе вечный скелетон и
          // unhandled rejection), колонка помечается сбойной — sentinel
          // пересоздаёт observer при смене loadingMore и сразу дёрнул бы
          // догрузку снова (шквал запросов и тостов при обрыве сети).
          // Пометка снимается свежей страницей колонки (рефеч, инвалидация)
          // — тогда догрузка снова разрешена.
          failedRef.current = { ...failedRef.current, [stageId]: true };
          settle();
          toast.error(ui.common.loadError);
        },
      );
    },
    [feedLimit, setBoard],
  );

  return {
    cursors,
    loadingMore,
    loadMore,
    /** Текущий `board` соответствует актуальным `queryKey` и `stageList`. */
    synced: stageList.length > 0 && committedSignature === boardSignature,
  };
}
