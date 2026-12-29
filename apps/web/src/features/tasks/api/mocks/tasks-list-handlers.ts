import { isOpenState } from '@nodus/contracts';

import { http, HttpResponse } from 'msw';

import { demoTasks } from '../../../../shared/mocks/data/tasks.js';
import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { taskWithFormulas } from '../../../../shared/custom-fields/formula/formula-dto.js';
import { taskRowValue } from '../../../../shared/views/list-ext/list-field-values.js';
import {
  applyMockExt,
  parseMockExt,
} from '../../../../shared/views/list-ext/mocks/mock-list-ext.js';
import { handleCreateDemoTask } from './tasks-create-handler.js';
import {
  filterDemoTasksByScope,
  typeNameOf,
  workflowDetailsForStages,
} from './tasks-list-scope.js';

/** Журнал/фиды колонок, счётчики, каталог стадий и создание задачи. */
export const tasksListHandlers = [
  http.get('/api/v1/tasks/counters', () => {
    const actor = getMockActor();
    const actionRequired = demoTasks.filter(
      (t) => t.stage.systemState !== 'closed' && t.assignee?.id === actor.id,
    ).length;
    const unreadMessages = demoTasks.filter(
      (t) => t.stage.systemState !== 'closed' && (t.unreadCommentsCount ?? 0) > 0,
    ).length;
    const empty = { urgent: 0, important: 0, normal: 0, quiet: 0 };
    return HttpResponse.json({
      actionRequired,
      unreadMessages,
      overdue: 0,
      buckets: { urgent: 0, important: 0, normal: unreadMessages, quiet: 0 },
      byRole: {
        assignee: { urgent: 0, important: 0, normal: unreadMessages, quiet: 0 },
        creator: { ...empty },
        coexecutor: { ...empty },
        observer: { ...empty },
      },
    });
  }),

  http.post('/api/v1/tasks/:id/view', () => new HttpResponse(null, { status: 204 })),

  http.get('/api/v1/tasks', ({ request }) => {
    const url = new URL(request.url);
    const stageId = url.searchParams.get('stageId');
    const stageIdsRaw = url.searchParams.get('stageIds');
    const stageIds = stageIdsRaw
      ? stageIdsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
    const mode = url.searchParams.get('mode');
    const projectId = url.searchParams.get('projectId');
    const assigneeId = url.searchParams.get('assigneeId');
    const typeId = url.searchParams.get('typeId');
    const search = url.searchParams.get('search')?.trim().toLowerCase() ?? '';
    const role = url.searchParams.get('role');
    const cursor = url.searchParams.get('cursor');
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 100);
    const actor = getMockActor();
    let filtered = filterDemoTasksByScope(demoTasks, {
      mode,
      role,
      projectId,
      actorId: actor.id,
    });
    if (stageId) {
      filtered = filtered.filter((t) => t.stage.id === stageId);
    } else if (stageIds && stageIds.length > 0) {
      const set = new Set(stageIds);
      filtered = filtered.filter((t) => set.has(t.stage.id));
    }
    if (typeId) {
      filtered = filtered.filter((t) => t.type.id === typeId);
    }
    if (assigneeId) {
      filtered = filtered.filter((t) => t.assignee?.id === assigneeId);
    }
    if (search) {
      filtered = filtered.filter(
        (t) => t.title.toLowerCase().includes(search) || String(t.number).includes(search),
      );
    }
    // Расширение списка (#435): предикаты/сортировка/группировка/итоги —
    // движок-зеркало серверного конвейера на демо-данных.
    const ext = parseMockExt(url);
    const hasExt =
      ext.filter.length > 0 ||
      ext.sort.length > 0 ||
      ext.group !== undefined ||
      ext.totals.length > 0;
    const extResult = hasExt
      ? applyMockExt({
          rows: filtered,
          ...ext,
          entity: 'task',
          valueOf: taskRowValue,
          definitions: demoCustomFieldDefinitions,
        })
      : null;
    const ordered = extResult ? extResult.items : filtered;
    const start = cursor ? Number(cursor) || 0 : 0;
    // Формулы типа (#632) считаются на чтении: DTO клонируется, хранимые
    // демо-задачи не мутируются.
    const items = ordered.slice(start, start + limit).map(taskWithFormulas);
    const next = start + limit < ordered.length ? String(start + limit) : null;
    return HttpResponse.json({
      items,
      nextCursor: next,
      ...(extResult?.groups ? { groups: extResult.groups } : {}),
      ...(extResult?.totals ? { totals: extResult.totals } : {}),
    });
  }),

  // Межтиповой каталог стадий (#378, #438): без typeId — статусы всех живых типов
  // с полями typeId/typeName; с typeId — статусы одного типа; счётчики уважают mode/role/projectId.
  http.get('/api/v1/tasks/stages', ({ request }) => {
    const searchParams = new URL(request.url).searchParams;
    const typeId = searchParams.get('typeId');
    const mode = searchParams.get('mode');
    const role = searchParams.get('role');
    const projectId = searchParams.get('projectId');
    const actor = getMockActor();
    const scopedTasks = filterDemoTasksByScope(demoTasks, {
      mode,
      role,
      projectId,
      actorId: actor.id,
    });
    const sources = workflowDetailsForStages(typeId);
    const stages = sources.flatMap((detail) =>
      detail.document.stages.map((s) => ({
        id: s.id,
        name: s.name,
        order: s.sortOrder,
        systemState: s.systemState,
        color: s.color,
        outcome: s.outcome,
        typeId: detail.typeIds[0],
        typeName: typeNameOf(detail.typeIds[0] ?? ''),
      })),
    );
    return HttpResponse.json(
      stages.map((s) => ({
        ...s,
        count: scopedTasks.filter((t) => t.stage.id === s.id).length,
        overdueCount: scopedTasks.filter(
          (t) =>
            t.stage.id === s.id &&
            t.deadline !== null &&
            new Date(t.deadline) < new Date() &&
            isOpenState(s.systemState),
        ).length,
      })),
    );
  }),

  /** Быстрое создание задачи из колонки доски (плюсик в шапке): делегировано в `handleCreateDemoTask`. */
  http.post('/api/v1/tasks', ({ request }) => handleCreateDemoTask(request)),
];
