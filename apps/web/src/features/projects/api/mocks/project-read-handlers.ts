import { http, HttpResponse } from 'msw';
import { ErrorCode, NO_PORTFOLIO_FILTER, listProjectsQuerySchema } from '@nodus/contracts';

import {
  evalMockFilterTree,
  mockTreeHasField,
  projectFieldGetter,
} from '../../../../shared/mocks/data/mock-filter-tree-eval.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import {
  projectListItemWithFormulas,
  projectWithFormulas,
} from '../../../../shared/custom-fields/formula/formula-dto.js';
import {
  canSeeProject,
  demoProjectMembersFor,
  detailOf,
  historyEntryOf,
  listItemOf,
  projectCustomFieldsOf,
  visibleProjectRows,
} from '../../../../shared/mocks/data/project-views.js';
import { demoProjectEvents } from '../../../../shared/mocks/data/project-events.js';
import {
  demoParticipantRowsOf,
  findDemoProjectRow,
} from '../../../../shared/mocks/data/projects.js';

const notFound = () =>
  HttpResponse.json({ code: ErrorCode.NOT_FOUND, message: 'Project not found' }, { status: 404 });

/** Мок-хранилище личных закреплений проектов: `${userId}:${projectId}` → ISO-время. */
const mockProjectPins = new Map<string, string>();
const pinKey = (userId: string, projectId: string) => `${userId}:${projectId}`;

/** Чтение журнала/карточки/участников (#52): видимый срез, серверные
 *  фильтры, keyset-курсор — зеркало API на мок-мире. */
export const projectReadHandlers = [
  http.get('/api/v1/projects', ({ request }) => {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const parsed = listProjectsQuerySchema.safeParse(params);
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid query' },
        { status: 422 },
      );
    }
    const query = parsed.data;
    const actor = getMockActor();
    let rows = visibleProjectRows(actor);
    if (query.scope === 'mine' || query.role) {
      rows = rows.filter((row) => demoParticipantRowsOf(row.id).some((p) => p.userId === actor.id));
    }
    if (query.role) {
      const sources = query.role === 'participant' ? ['task', 'member'] : [query.role];
      rows = rows.filter((row) =>
        demoParticipantRowsOf(row.id).some(
          (p) => p.userId === actor.id && sources.includes(p.source),
        ),
      );
    }
    if (query.visibility) rows = rows.filter((row) => row.visibility === query.visibility);
    if (query.status) rows = rows.filter((row) => row.status === query.status);
    if (query.portfolioId) {
      rows = rows.filter((row) =>
        query.portfolioId === NO_PORTFOLIO_FILTER
          ? row.portfolioId === null
          : row.portfolioId === query.portfolioId,
      );
    }
    if (query.clientId) rows = rows.filter((row) => row.clientId === query.clientId);
    if (query.memberId) {
      rows = rows.filter((row) =>
        demoParticipantRowsOf(row.id).some((p) => p.userId === query.memberId),
      );
    }
    if (query.filterTree) {
      const hasArchived = mockTreeHasField(query.filterTree, 'archived');
      if (!hasArchived) rows = rows.filter((row) => row.archivedAt === null);
      rows = rows.filter((row) =>
        evalMockFilterTree(query.filterTree, projectFieldGetter(row.id, row, actor), actor.id),
      );
    } else if (query.archived !== 'all' && query.archived !== 'only') {
      rows = rows.filter((row) => row.archivedAt === null);
    }
    if (query.search) {
      const needle = query.search.toLowerCase();
      rows = rows.filter(
        (row) =>
          row.name.toLowerCase().includes(needle) ||
          (row.code ?? '').toLowerCase().includes(needle),
      );
    }
    rows = [...rows].sort((a, b) => {
      const pinA = mockProjectPins.get(pinKey(actor.id, a.id)) ?? null;
      const pinB = mockProjectPins.get(pinKey(actor.id, b.id)) ?? null;
      if (Boolean(pinA) !== Boolean(pinB)) return pinA ? -1 : 1;
      if (pinA && pinB && pinA !== pinB) return pinB.localeCompare(pinA);
      return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
    });
    if (query.cursor) {
      try {
        const cursor = JSON.parse(query.cursor) as {
          at: string;
          id: string;
          pinnedAt?: string | null;
        };
        rows = rows.filter((row) => {
          const pin = mockProjectPins.get(pinKey(actor.id, row.id)) ?? null;
          if (cursor.pinnedAt) {
            return (
              pin === null ||
              pin < cursor.pinnedAt ||
              (pin === cursor.pinnedAt &&
                (row.updatedAt < cursor.at || (row.updatedAt === cursor.at && row.id < cursor.id)))
            );
          }
          return (
            pin === null &&
            (row.updatedAt < cursor.at || (row.updatedAt === cursor.at && row.id < cursor.id))
          );
        });
      } catch {
        return HttpResponse.json(
          { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid cursor' },
          { status: 422 },
        );
      }
    }
    const page = rows.slice(0, query.limit);
    // Строка журнала несёт значения атрибутов, имена ссылок и формульное
    // состояние (#632, Р9): колонки атрибутов и значок fx в списке.
    const items = page.map((row) => {
      const pinnedAt = mockProjectPins.get(pinKey(actor.id, row.id)) ?? null;
      return {
        ...projectListItemWithFormulas(listItemOf(row, actor), projectCustomFieldsOf(row)),
        isPinned: pinnedAt !== null,
        pinnedAt,
      };
    });
    const last = page[page.length - 1];
    return HttpResponse.json({
      items,
      nextCursor:
        rows.length > query.limit && last
          ? JSON.stringify({
              at: last.updatedAt,
              id: last.id,
              pinnedAt: mockProjectPins.get(pinKey(actor.id, last.id)) ?? null,
            })
          : null,
    });
  }),

  http.get('/api/v1/projects/counters', () =>
    HttpResponse.json({
      actionRequired: 0,
      buckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    }),
  ),

  http.post('/api/v1/projects/:id/view', () => new HttpResponse(null, { status: 204 })),

  http.post('/api/v1/projects/:id/pin', ({ params }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    mockProjectPins.set(pinKey(actor.id, row.id), new Date().toISOString());
    return new HttpResponse(null, { status: 204 });
  }),

  http.delete('/api/v1/projects/:id/pin', ({ params }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    mockProjectPins.delete(pinKey(actor.id, row.id));
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/v1/projects/:id', ({ params }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    const pinnedAt = mockProjectPins.get(pinKey(actor.id, row.id)) ?? null;
    // Формулы типа проекта (#632) — на чтении, поверх клонированного DTO.
    return HttpResponse.json({
      ...projectWithFormulas(detailOf(row, actor), row.typeId),
      isPinned: pinnedAt !== null,
      pinnedAt,
    });
  }),

  http.get('/api/v1/projects/:id/members', ({ params }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    return HttpResponse.json({ items: demoProjectMembersFor(row.id), nextCursor: null });
  }),

  http.get('/api/v1/projects/:id/external-task-members', ({ params }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    return HttpResponse.json({ items: [] });
  }),

  http.get('/api/v1/projects/:id/secret-preview', ({ params }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    // Демо-мир: участники из задач — «останутся участниками», наблюдатели —
    // «потеряют доступ». Зеркало правила #541, роли задач не детализируем.
    const members = demoProjectMembersFor(row.id);
    return HttpResponse.json({
      willBecomeMembers: members
        .filter((member) => member.source === 'task' || member.source === 'member')
        .map((member) => ({ user: member.user, roles: ['assignee'], taskCount: 1 })),
      willLoseAccess: members
        .filter((member) => member.source === 'observer')
        .map((member) => ({
          user: member.user,
          kind: member.observerKind === 'joined' ? 'joined' : 'observer',
          taskCount: 0,
        })),
    });
  }),

  http.get('/api/v1/projects/:id/history', ({ params, request }) => {
    const row = findDemoProjectRow(String(params.id));
    const actor = getMockActor();
    if (!row || !canSeeProject(row, actor)) return notFound();
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get('limit') ?? 30);
    const cursor = url.searchParams.get('cursor');
    let events = demoProjectEvents
      .filter((event) => event.projectId === row.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    if (cursor) {
      try {
        const position = JSON.parse(cursor) as { at: string; id: string };
        events = events.filter(
          (event) =>
            event.createdAt < position.at ||
            (event.createdAt === position.at && event.id < position.id),
        );
      } catch {
        return HttpResponse.json(
          { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid cursor' },
          { status: 422 },
        );
      }
    }
    const page = events.slice(0, limit);
    const last = page[page.length - 1];
    return HttpResponse.json({
      items: page.map(historyEntryOf),
      nextCursor:
        events.length > limit && last ? JSON.stringify({ at: last.createdAt, id: last.id }) : null,
    });
  }),
];
