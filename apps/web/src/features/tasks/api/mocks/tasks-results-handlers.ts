import { http, HttpResponse } from 'msw';
import {
  ErrorCode,
  errorMessages,
  taskResultCreateBodySchema,
  type TaskResult,
} from '@nodus/contracts';

import { demoTasks, detailsExtra, taskDetailOf } from '../../../../shared/mocks/data/tasks.js';
import { currentAuthUser, userRef } from '../../../../shared/mocks/data/users.js';

const findTask = (id: unknown) => demoTasks.find((t) => t.id === id);
const notFound = () =>
  HttpResponse.json(
    { code: ErrorCode.NOT_FOUND, message: errorMessages[ErrorCode.NOT_FOUND] },
    { status: 404 },
  );
const invalid = () =>
  HttpResponse.json(
    { code: ErrorCode.VALIDATION_FAILED, message: errorMessages[ErrorCode.VALIDATION_FAILED] },
    { status: 400 },
  );

/** MSW-хендлеры результатов задачи (`GET/POST/PATCH/DELETE /tasks/:id/results`, #1848). */
export const taskResultMockHandlers = [
  http.get('/api/v1/tasks/:id/results', ({ params }) => {
    const task = findTask(params.id);
    if (!task) return notFound();
    const current = detailsExtra[task.id]?.result;
    return HttpResponse.json({ items: current ? [current] : [], nextCursor: null });
  }),

  http.post('/api/v1/tasks/:id/results', async ({ params, request }) => {
    const task = findTask(params.id);
    if (!task) return notFound();
    const parsed = taskResultCreateBodySchema.safeParse(await request.json());
    if (!parsed.success) return invalid();
    const result: TaskResult = {
      id: crypto.randomUUID(),
      text: parsed.data.text,
      messageIds: parsed.data.messageIds ?? [],
      attachmentIds: parsed.data.attachmentIds ?? [],
      fileIds: parsed.data.fileIds ?? [],
      files: [],
      author: userRef(currentAuthUser.id),
      createdAt: new Date().toISOString(),
      updatedAt: null,
      canEdit: true,
      canDelete: true,
    };
    const extra = (detailsExtra[task.id] ??= {
      description: taskDetailOf(task).description,
      observers: [],
      checklist: [],
      createdAt: task.updatedAt,
    });
    extra.result = result;
    return HttpResponse.json(result, { status: 201 });
  }),

  http.patch('/api/v1/tasks/:id/results/:resultId', async ({ params, request }) => {
    const task = findTask(params.id);
    const extra = task ? detailsExtra[task.id] : undefined;
    if (!task || !extra?.result || extra.result.id !== params.resultId) return notFound();
    const raw = (await request.json()) as { text?: string; fileIds?: string[] };
    extra.result = { ...extra.result, ...raw, updatedAt: new Date().toISOString() };
    return HttpResponse.json(extra.result);
  }),

  http.delete('/api/v1/tasks/:id/results/:resultId', ({ params }) => {
    const task = findTask(params.id);
    const extra = task ? detailsExtra[task.id] : undefined;
    if (!task || !extra?.result || extra.result.id !== params.resultId) return notFound();
    extra.result = null;
    return HttpResponse.json({ result: null, resultsCount: 0 });
  }),
];
