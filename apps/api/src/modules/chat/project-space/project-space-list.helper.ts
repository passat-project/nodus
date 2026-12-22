import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  hasActionableUnread,
  totalUnreadBuckets,
  ui,
  unreadPriorityRank,
  type ListProjectMessengerQuery,
  type ProjectColor,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import type { ProjectChatUserState } from '../../projects/ports/project-reader.port.js';
import type { NoProjectAggregate } from './project-space-entities.repository.js';
import type { ProjectLastPreviewRow, ProjectListAggregateRow } from './project-space.repository.js';

/** Промежуточная запись-кандидат для сортировки и пагинации вкладки «Проекты». */
export interface ProjectCandidateRow {
  item: ProjectMessengerItem;
  previewRow?: ProjectLastPreviewRow;
  activityMs: number;
}

/**
 * Собирает и сортирует список проектов + виртуальной строки «Другие задачи и письма» (#1510, #1761):
 * - фильтрация завершённых по `hasActionableUnread` и флага `unreadOnly`;
 * - виртуальная строка всегда закреплена первой сверху (по аналогии с «Избранным» в чатах);
 * - далее приоритетная рабочая очередь: Закреплённые → ⚡ → 🔴 → ⚪ → тихие/прочитанные, внутри по времени.
 */
export function buildSortedProjectCandidates(opts: {
  projects: readonly ProjectChatUserState[];
  aggregates: ReadonlyMap<string, ProjectListAggregateRow>;
  previews: ReadonlyMap<string, ProjectLastPreviewRow>;
  noProjectAgg: NoProjectAggregate | null;
  query: ListProjectMessengerQuery;
  needle?: string;
}): ProjectCandidateRow[] {
  const { projects, aggregates, previews, noProjectAgg, query, needle } = opts;
  const candidates: ProjectCandidateRow[] = [];

  for (const p of projects) {
    const agg = aggregates.get(p.id);
    const unread = agg?.unread ?? { ...EMPTY_UNREAD_BUCKETS };
    if (!query.includeClosed && !needle && p.closed && !hasActionableUnread(unread)) continue;
    if (query.unreadOnly && totalUnreadBuckets(unread) === 0) continue;
    candidates.push({
      item: {
        id: p.id,
        name: p.name,
        code: p.code,
        color: p.color as ProjectColor,
        ...(p.icon ? { icon: p.icon as ProjectMessengerItem['icon'] } : {}),
        closed: p.closed,
        hasFolders: p.hasFolders,
        hasLetters: agg?.hasLetters ?? false,
        membersCount: p.membersCount ?? 0,
        pinned: agg?.pinned ?? false,
        muted: agg?.muted ?? false,
        unread,
        lastActivityAt: agg?.lastActivityAt ? agg.lastActivityAt.toISOString() : null,
        lastPreview: null,
      },
      previewRow: previews.get(p.id),
      activityMs: agg?.lastActivityAt?.getTime() ?? -1,
    });
  }

  if (noProjectAgg) {
    const title = ui.chat.projectSpace.noProjectTitle;
    const matchesSearch = !needle || title.toLowerCase().includes(needle);
    const visibleByState =
      noProjectAgg.hasOpenOrUnread ||
      ((Boolean(query.includeClosed) || Boolean(needle)) && noProjectAgg.hasAny);
    const matchesUnread = !query.unreadOnly || totalUnreadBuckets(noProjectAgg.unread) > 0;
    if (matchesSearch && visibleByState && matchesUnread) {
      candidates.push({
        item: {
          id: NO_PROJECT_SPACE_ID,
          virtual: 'no_project',
          name: title,
          code: null,
          color: 'blue',
          closed: false,
          hasFolders: false,
          hasLetters: noProjectAgg.hasLetters,
          membersCount: 0,
          // Виртуальный раздел всегда закреплён первым сверху, как «Избранное» в чатах (#1761).
          pinned: true,
          muted: false,
          unread: noProjectAgg.unread,
          lastActivityAt: noProjectAgg.lastActivityAt
            ? noProjectAgg.lastActivityAt.toISOString()
            : null,
          lastPreview: null,
        },
        previewRow: noProjectAgg.lastPreview ?? undefined,
        activityMs: noProjectAgg.lastActivityAt?.getTime() ?? -1,
      });
    }
  }

  return candidates.sort((a, b) => {
    const virtualDiff =
      Number(b.item.virtual === 'no_project') - Number(a.item.virtual === 'no_project');
    if (virtualDiff !== 0) return virtualDiff;
    const pinDiff = Number(b.item.pinned) - Number(a.item.pinned);
    if (pinDiff !== 0) return pinDiff;
    const prioDiff = unreadPriorityRank(b.item.unread) - unreadPriorityRank(a.item.unread);
    if (prioDiff !== 0) return prioDiff;
    if (a.activityMs !== b.activityMs) return b.activityMs - a.activityMs;
    return a.item.name.localeCompare(b.item.name, 'ru');
  });
}
