import { http, HttpResponse } from 'msw';
import {
  ErrorCode,
  createTaskTemplateBodySchema,
  updateTaskTemplateBodySchema,
  type TaskTemplate,
} from '@nodus/contracts';

import { mockTypes, nextId } from '../../../../shared/mocks/data/process-types-store.js';

/** Моки раздела «Шаблоны» типа задачи (#436): список (живые/с архивом),
 *  создание, правка, архив и возврат. Массив живёт в памяти процесса — как
 *  у соседних моков; шаблоны принадлежат только живым типам задачи. */

const validationFailed = () =>
  HttpResponse.json(
    { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
    { status: 422 },
  );
const notFound = () =>
  HttpResponse.json({ code: ErrorCode.NOT_FOUND, message: 'Not found' }, { status: 404 });

const mockTaskTemplates: TaskTemplate[] = [];

/** Живой тип задачи — владелец шаблонов (у писем и архива шаблонов нет). */
function taskTypeOf(typeId: unknown): boolean {
  const type = mockTypes.find((entry) => entry.id === typeId);
  return Boolean(type && type.category === 'task' && !type.archivedAt);
}

function setArchived(id: unknown, archived: boolean) {
  const template = mockTaskTemplates.find((entry) => entry.id === id);
  if (!template) return notFound();
  template.archivedAt = archived ? new Date().toISOString() : null;
  return HttpResponse.json(template);
}

export const taskTemplateHandlers = [
  http.get('/api/v1/workflows/types/:typeId/templates', ({ request, params }) => {
    const typeId = String(params.typeId);
    if (!taskTypeOf(typeId)) return notFound();
    const archived = new URL(request.url).searchParams.get('archived') === 'include';
    const items = mockTaskTemplates.filter(
      (entry) => entry.typeId === typeId && (archived || !entry.archivedAt),
    );
    return HttpResponse.json(items);
  }),

  http.post('/api/v1/workflows/types/:typeId/templates', async ({ request, params }) => {
    const typeId = String(params.typeId);
    if (!taskTypeOf(typeId)) return notFound();
    const parsed = createTaskTemplateBodySchema.safeParse(await request.json());
    if (!parsed.success) return validationFailed();
    const template: TaskTemplate = {
      id: nextId(),
      typeId,
      sortOrder: mockTaskTemplates.filter((entry) => entry.typeId === typeId).length,
      archivedAt: null,
      ...parsed.data,
    };
    mockTaskTemplates.push(template);
    return HttpResponse.json(template, { status: 201 });
  }),

  http.patch('/api/v1/workflows/templates/:id', async ({ request, params }) => {
    const parsed = updateTaskTemplateBodySchema.safeParse(await request.json());
    if (!parsed.success) return validationFailed();
    const template = mockTaskTemplates.find((entry) => entry.id === params.id);
    if (!template) return notFound();
    Object.assign(template, parsed.data);
    return HttpResponse.json(template);
  }),

  http.post('/api/v1/workflows/templates/:id/archive', ({ params }) =>
    setArchived(params.id, true),
  ),
  http.post('/api/v1/workflows/templates/:id/restore', ({ params }) =>
    setArchived(params.id, false),
  ),
];
