import { useEffect, useRef, useState } from 'react';
import type { DesktopUnreadBadge, UnreadBuckets } from '@nodus/contracts';

import { useAbsenceCounters } from '../api/absence-counters.js';
import { useCalendarCounters } from '../api/calendar-counters.js';
import { useLetterCounters } from '../api/letters-counters.js';
import { useProjectCounters } from '../api/projects-counters.js';
import { useTaskCounters } from '../api/tasks-counters.js';
import { desktopSetUnreadBadge } from '../desktop/desktop-bridge.js';
import { useChatUnreadSummary } from './chat-queries.js';

/** Базовое имя вкладки (index.html). */
const BASE_TITLE = 'Nodus';

/**
 * Переопределение заголовка браузерной вкладки для специализированных страниц
 * (например, `/files/$fileId`, #2012): при активном значении `useUnreadTitle`
 * сохраняет имя документа в `document.title` и не перебивает его счётчиком.
 */
let browserDocumentTitleOverride: string | null = null;
const titleOverrideListeners = new Set<() => void>();

/** Задать или снять переопределение заголовка браузерной вкладки (`null` — вернуть стандартный). */
export function setBrowserDocumentTitleOverride(title: string | null): void {
  const normalized = title?.trim() || null;
  if (browserDocumentTitleOverride === normalized) return;
  browserDocumentTitleOverride = normalized;
  for (const listener of titleOverrideListeners) listener();
}

/**
 * Вычисляет состояние глобального бейджа из 4-уровневых счётчиков всех модулей
 * (#1425, решение владельца 14.12.2026):
 * - `urgent > 0` → режим «молния» (`priority: 'urgent'`, без цифр на иконке);
 * - `important > 0` → красный счётчик (`priority: 'important'`, сумма важных);
 * - `normal` и `quiet` бейдж не зажигают (чистая иконка, без шума на фоне миграции).
 */
export function computeUnreadBadge(
  bucketsList: ReadonlyArray<UnreadBuckets | undefined>,
): DesktopUnreadBadge | null {
  let urgent = 0;
  let important = 0;
  for (const buckets of bucketsList) {
    if (!buckets) continue;
    urgent += Math.max(0, buckets.urgent);
    important += Math.max(0, buckets.important);
  }
  if (urgent > 0) {
    return { count: urgent, priority: 'urgent' };
  }
  if (important > 0) {
    return { count: important, priority: 'important' };
  }
  return null;
}

/** Форматирует заголовок вкладки браузера по состоянию бейджа (#1425). */
export function formatUnreadTitle(badge: DesktopUnreadBadge | null): string {
  if (!badge) return BASE_TITLE;
  if (badge.priority === 'urgent') return `⚡ ${BASE_TITLE}`;
  return `(${badge.count}) ${BASE_TITLE}`;
}

/**
 * Заголовок вкладки и бейдж десктоп-оболочки (#254, #1416, #1425):
 * читает те же живые TanStack Query кэши счётчиков `UnreadBuckets`, что и
 * левая рейка `NodeRail` (Мессенджер, Задачи, Корреспонденция, Проекты, Календарь),
 * не создавая лишних HTTP-запросов. Учитывает только 2 старших уровня:
 * молния (`urgent`) и красный счётчик (`important`); серые (`normal`) и
 * тихие (`quiet`) события не зажигают бейдж.
 */
export function useUnreadTitle(): void {
  const { data: unread } = useChatUnreadSummary();
  const { data: taskCounters } = useTaskCounters();
  const { data: letterCounters } = useLetterCounters();
  const { data: projectCounters } = useProjectCounters();
  const { data: calendarCounters } = useCalendarCounters();
  const { data: absenceCounters } = useAbsenceCounters();

  const lastSentKeyRef = useRef<string | null>(null);
  const [titleOverride, setTitleOverride] = useState<string | null>(
    () => browserDocumentTitleOverride,
  );

  useEffect(() => {
    const sync = () => setTitleOverride(browserDocumentTitleOverride);
    titleOverrideListeners.add(sync);
    sync();
    return () => {
      titleOverrideListeners.delete(sync);
    };
  }, []);

  const badge = computeUnreadBadge([
    unread?.total,
    taskCounters?.buckets,
    letterCounters?.buckets,
    projectCounters?.buckets,
    calendarCounters?.buckets,
    absenceCounters?.buckets,
  ]);
  const badgePriority = badge?.priority ?? null;
  const badgeCount = badge?.count ?? 0;

  useEffect(() => {
    const current =
      badgePriority !== null && badgeCount > 0
        ? { priority: badgePriority, count: badgeCount }
        : null;
    document.title = titleOverride
      ? `${titleOverride} — ${BASE_TITLE}`
      : formatUnreadTitle(current);
    // Дедупликация IPC-вызовов: при неизменном (priority, count) не дёргаем мост.
    const key = current ? `${current.priority}:${current.count}` : 'none';
    if (lastSentKeyRef.current !== key) {
      lastSentKeyRef.current = key;
      void desktopSetUnreadBadge(current).catch(() => undefined);
    }
  }, [badgePriority, badgeCount, titleOverride]);

  useEffect(
    () => () => {
      document.title = BASE_TITLE;
      lastSentKeyRef.current = null;
      void desktopSetUnreadBadge(null).catch(() => undefined);
    },
    [],
  );
}
