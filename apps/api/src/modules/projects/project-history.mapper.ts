import type {
  ProjectHistoryEntry,
  ProjectHistoryKind,
  ProjectHistoryMember,
  ProjectPortfolioCount,
  ProjectStatus,
  UserRef,
} from '@nodus/contracts';

import {
  changedUsersOf,
  membershipChangesOf,
  PROJECT_EVENT_KINDS,
  reasonOf,
  stringArrayOf,
  viaOf,
  visibilityOf,
  type ProjectEventRow,
} from './project-history.repository.js';

/** Агрегирует счётчики активных/завершённых/архивных проектов по портфелям (#559). */
export function aggregatePortfolioCounts(
  rows: readonly { portfolioId: string | null; status: string; count: number }[],
): ProjectPortfolioCount[] {
  const empty = (portfolioId: string | null): ProjectPortfolioCount => ({
    portfolioId,
    active: 0,
    completed: 0,
    archived: 0,
  });
  const byPortfolio = new Map<string | null, ProjectPortfolioCount>();
  for (const row of rows) {
    const entry = byPortfolio.get(row.portfolioId) ?? empty(row.portfolioId);
    if (row.status === 'active' || row.status === 'completed' || row.status === 'archived') {
      entry[row.status] = row.count;
    }
    byPortfolio.set(row.portfolioId, entry);
  }
  if (!byPortfolio.has(null)) byPortfolio.set(null, empty(null));
  return [...byPortfolio.values()];
}

/** Собирает уникальные ID пользователей из страницы событий истории проекта. */
export function collectProjectHistoryUserIds(page: readonly ProjectEventRow[]): string[] {
  const userIds = new Set<string>();
  for (const row of page) {
    if (row.actorId) userIds.add(row.actorId);
    for (const userId of changedUsersOf(row.payload)) userIds.add(userId);
    for (const change of membershipChangesOf(row.payload)) userIds.add(change.userId);
  }
  return [...userIds];
}

/** Маппит сырые outbox-события проекта в DTO истории `ProjectHistoryEntry[]`. */
export function mapProjectHistoryEntries(
  page: readonly ProjectEventRow[],
  refs: ReadonlyMap<string, UserRef>,
): ProjectHistoryEntry[] {
  return page.map((row) => {
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const status = typeof payload.status === 'string' ? (payload.status as ProjectStatus) : null;
    const baseKind = PROJECT_EVENT_KINDS[row.type] ?? 'updated';
    let kind: ProjectHistoryKind = baseKind;
    if (baseKind === 'updated') {
      if (payload.archived === true) kind = 'archived';
      else if (payload.archived === false) kind = 'unarchived';
      else if (status !== null) kind = 'status_changed';
    }
    const via = viaOf(payload);
    return {
      id: row.id,
      kind,
      actor: row.actorId ? (refs.get(row.actorId) ?? null) : null,
      createdAt: row.createdAt.toISOString(),
      fields: Array.isArray(payload.fields)
        ? payload.fields.filter((field): field is string => typeof field === 'string')
        : [],
      status,
      users: changedUsersOf(row.payload).flatMap((userId) => refs.get(userId) ?? []),
      members: membershipChangesOf(row.payload).flatMap((change): ProjectHistoryMember[] => {
        const user = refs.get(change.userId);
        return user ? [{ user, action: change.action, from: change.from, to: change.to }] : [];
      }),
      reason: reasonOf(row.payload),
      visibility: visibilityOf(row.payload),
      automatic: payload.automatic === true || via !== null,
      name: typeof payload.name === 'string' ? payload.name : null,
      ...(via ? { via } : {}),
      ...(kind === 'node_action'
        ? {
            nodeId: typeof payload.nodeId === 'string' ? payload.nodeId : null,
            nodeName: typeof payload.nodeName === 'string' ? payload.nodeName : null,
            actionName: typeof payload.actionName === 'string' ? payload.actionName : null,
            comment: typeof payload.comment === 'string' ? payload.comment : null,
            adminBypass: payload.adminBypass === true,
          }
        : {}),
      ...(kind === 'stage_changed'
        ? {
            fromStageName: typeof payload.fromStageName === 'string' ? payload.fromStageName : null,
            toStageName: typeof payload.toStageName === 'string' ? payload.toStageName : null,
            transitionName:
              typeof payload.transitionName === 'string' ? payload.transitionName : null,
            comment: typeof payload.comment === 'string' ? payload.comment : null,
            overrideReason:
              typeof payload.overrideReason === 'string' ? payload.overrideReason : null,
            overriddenGates: stringArrayOf(payload.overriddenGates),
            adminBypass: payload.adminBypass === true,
          }
        : {}),
      ...(kind === 'action_pressed'
        ? {
            actionName: typeof payload.actionName === 'string' ? payload.actionName : null,
            comment: typeof payload.comment === 'string' ? payload.comment : null,
            overrideReason:
              typeof payload.overrideReason === 'string' ? payload.overrideReason : null,
            overriddenGates: stringArrayOf(payload.overriddenGates),
            adminBypass: payload.adminBypass === true,
          }
        : {}),
      ...(kind === 'composition_created'
        ? {
            foldersCreated:
              typeof payload.foldersCreated === 'number' ? payload.foldersCreated : undefined,
          }
        : {}),
      ...(kind === 'scheme_updated' || kind === 'scheme_triggered'
        ? {
            comment:
              typeof payload.reason === 'string'
                ? payload.reason
                : typeof payload.comment === 'string'
                  ? payload.comment
                  : null,
          }
        : {}),
    };
  });
}
