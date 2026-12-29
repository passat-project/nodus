import { totalUnreadBuckets, type UnreadBuckets } from '@nodus/contracts';

import { useAbsenceCounters } from '../../shared/api/absence-counters.js';
import { useCalendarCounters } from '../../shared/api/calendar-counters.js';
import { useLetterCounters } from '../../shared/api/letters-counters.js';
import { useProjectCounters } from '../../shared/api/projects-counters.js';
import { useTaskCounters } from '../../shared/api/tasks-counters.js';
import { useChatUnreadSummary } from '../../shared/chat/chat-queries.js';
import type { NavModuleDef } from './nav-registry.js';

/**
 * Единые счётчики непрочитанного и бейджей для всех рабочих модулей левой рейки (#1416, #1485).
 */
export function useNodeRailCounters() {
  const { data: unreadSummary } = useChatUnreadSummary();
  const { data: letterCounters } = useLetterCounters();
  const { data: taskCounters } = useTaskCounters();
  const { data: projectCounters } = useProjectCounters();
  const { data: calendarCounters } = useCalendarCounters();
  const { data: absenceCounters } = useAbsenceCounters();

  /** Единый 4-уровневый счётчик `UnreadBuckets` на левой рейке. */
  const unreadOf = (m: NavModuleDef): UnreadBuckets | undefined => {
    if (m.badge === 'chat') return unreadSummary?.total;
    if (m.badge === 'tasks') return taskCounters?.buckets;
    if (m.badge === 'letters') return letterCounters?.buckets;
    if (m.badge === 'projects') return projectCounters?.buckets;
    if (m.badge === 'calendar') return calendarCounters?.buckets;
    if (m.badge === 'company') return absenceCounters?.buckets;
    return undefined;
  };

  /** Числовой итог для режима настройки порядка рейки. */
  const badges = (m: NavModuleDef): number | undefined => {
    const n = totalUnreadBuckets(unreadOf(m));
    return n || undefined;
  };

  return { unreadOf, badges };
}
