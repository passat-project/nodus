import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, TASK_ATTACHMENT_LIMITS } from '@nodus/contracts';

import {
  demoTaskAttachments,
  demoTaskMessages,
  demoTasks,
} from '../../../../shared/mocks/data/tasks.js';
import { tasksAttachmentsHandlers } from './tasks-attachments-handlers.js';

const server = setupServer(...tasksAttachmentsHandlers);

/** Формирует валидное multipart/form-data тело без конфликта jsdom File ↔ undici FormData. */
function multipartBody(
  fields: Record<string, string>,
  file: { name: string; content: string; mime?: string },
) {
  const boundary = '----nodus-test-boundary';
  const chunks: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
  }
  chunks.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime ?? 'text/plain'}\r\n\r\n${file.content}\r\n`,
  );
  chunks.push(`--${boundary}--\r\n`);
  return {
    body: chunks.join(''),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

describe('MSW tasksAttachmentsHandlers parity (#495)', () => {
  const openTask = demoTasks.find((t) => t.stage.systemState !== 'closed')!;
  const closedTask = demoTasks.find((t) => t.stage.systemState === 'closed');
  const snapshotAttachments = structuredClone(demoTaskAttachments);
  const initialMessagesLen = demoTaskMessages.length;

  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(() => {
    server.resetHandlers();
    for (const key of Object.keys(demoTaskAttachments)) delete demoTaskAttachments[key];
    Object.assign(demoTaskAttachments, structuredClone(snapshotAttachments));
    demoTaskMessages.splice(initialMessagesLen);
  });
  afterAll(() => server.close());

  it('возвращает 404 для несуществующей задачи', async () => {
    const req = multipartBody({}, { name: 'a.txt', content: 'abc' });
    const res = await fetch(
      'http://localhost/api/v1/tasks/00000000-0000-4000-8000-999999999999/attachments',
      {
        method: 'POST',
        ...req,
      },
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe(ErrorCode.NOT_FOUND);
  });

  it('при source=card склеивает 2 файла одного batchId в 1 тихую строку, при source=create молчит', async () => {
    const batchId = '99999999-9999-4999-8999-999999999991';
    const upload = async (name: string, source: 'card' | 'create', bId?: string) => {
      const fields: Record<string, string> = { source };
      if (bId) fields.batchId = bId;
      const req = multipartBody(fields, { name, content: 'hello' });
      return fetch(`http://localhost/api/v1/tasks/${openTask.id}/attachments`, {
        method: 'POST',
        ...req,
      });
    };

    const rCreate = await upload('init.txt', 'create');
    expect(rCreate.status).toBe(201);
    expect(demoTaskMessages.length).toBe(initialMessagesLen);

    const r1 = await upload('one.txt', 'card', batchId);
    const r2 = await upload('two.txt', 'card', batchId);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);

    const addedMsgs = demoTaskMessages.slice(initialMessagesLen);
    expect(addedMsgs).toHaveLength(1);
    expect(addedMsgs[0]?.block?.kind).toBe('system');
    if (addedMsgs[0]?.block?.kind === 'system') {
      expect(addedMsgs[0].block.files?.map((f) => f.name)).toEqual(['one.txt', 'two.txt']);
    }

    // Удаление файла сбрасывает url в старой строке и пишет строку удаления.
    const created = (await r1.json()) as { id: string; fileId: string };
    const rDel = await fetch(
      `http://localhost/api/v1/tasks/${openTask.id}/attachments/${created.id}`,
      { method: 'DELETE' },
    );
    expect(rDel.status).toBe(204);
    expect(demoTaskMessages.slice(initialMessagesLen)).toHaveLength(2);
    if (addedMsgs[0]?.block?.kind === 'system') {
      const removedRef = addedMsgs[0].block.files?.find((f) => f.fileId === created.fileId);
      expect(removedRef?.url).toBeNull();
    }
  });

  it('возвращает 409 на 21-м файле и на закрытой задаче', async () => {
    demoTaskAttachments[openTask.id] = Array.from(
      { length: TASK_ATTACHMENT_LIMITS.maxFiles },
      (_, idx) => ({
        id: `81000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
        fileId: `82000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
        name: `f${idx}.txt`,
        mime: 'text/plain',
        size: 10,
        previewKind: 'file',
        url: '/u',
        pdfUrl: null,
        uploadedBy: openTask.creator,
        canDelete: true,
        createdAt: new Date().toISOString(),
      }),
    );
    const reqLimit = multipartBody({}, { name: '21.txt', content: 'x' });
    const resLimit = await fetch(`http://localhost/api/v1/tasks/${openTask.id}/attachments`, {
      method: 'POST',
      ...reqLimit,
    });
    expect(resLimit.status).toBe(409);
    expect((await resLimit.json()).code).toBe(ErrorCode.TASK_ATTACHMENT_LIMIT);

    if (closedTask) {
      const reqClosed = multipartBody({}, { name: 'closed.txt', content: 'x' });
      const resClosed = await fetch(`http://localhost/api/v1/tasks/${closedTask.id}/attachments`, {
        method: 'POST',
        ...reqClosed,
      });
      expect(resClosed.status).toBe(409);
      expect((await resClosed.json()).code).toBe(ErrorCode.TASK_CLOSED_ATTACHMENTS);
    }
  });
});
