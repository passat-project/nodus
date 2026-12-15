import type { AuthUser, TaskAttachment } from '@nodus/contracts';
import type { FastifyRequest } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readTaskAttachmentMultipart } from './task-attachment-upload.js';
import { TaskAttachmentsController } from './task-attachments.controller.js';
import type { TaskAttachmentsService } from './task-attachments.service.js';

vi.mock('./task-attachment-upload.js', () => ({
  readTaskAttachmentMultipart: vi.fn(),
}));

const USER = { id: 'u1', permissions: [] } as unknown as AuthUser;
const TASK_ID = '11111111-1111-4111-8111-111111111111';
const ATT_ID = '22222222-2222-4222-8222-222222222222';
const REQ = {} as FastifyRequest;

describe('TaskAttachmentsController (#495)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('upload вызывает сервис с разобранным файлом и всегда вызывает cleanup()', async () => {
    const cleanup = vi.fn(async () => undefined);
    const file = { name: 'doc.pdf', mime: 'application/pdf', size: 10, path: '/tmp/0.upload' };
    const batchId = '33333333-3333-4333-8333-333333333333';
    vi.mocked(readTaskAttachmentMultipart).mockResolvedValueOnce({
      source: 'card',
      batchId,
      file,
      cleanup,
    });
    const expected = { id: ATT_ID } as TaskAttachment;
    const service = {
      assertCanUpload: vi.fn(async () => undefined),
      upload: vi.fn(async () => expected),
      remove: vi.fn(async () => undefined),
    };
    const controller = new TaskAttachmentsController(service as unknown as TaskAttachmentsService);

    const res = await controller.upload(USER, TASK_ID, REQ);

    expect(res).toBe(expected);
    expect(service.assertCanUpload).toHaveBeenCalledWith(USER, TASK_ID);
    expect(service.upload).toHaveBeenCalledWith(USER, TASK_ID, {
      source: 'card',
      batchId,
      file,
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('upload вызывает cleanup() в finally даже при ошибке сервиса', async () => {
    const cleanup = vi.fn(async () => undefined);
    const file = { name: 'doc.pdf', mime: 'application/pdf', size: 10, path: '/tmp/0.upload' };
    vi.mocked(readTaskAttachmentMultipart).mockResolvedValueOnce({
      source: 'create',
      batchId: undefined,
      file,
      cleanup,
    });
    const service = {
      assertCanUpload: vi.fn(async () => undefined),
      upload: vi.fn(async () => {
        throw new Error('limit reached');
      }),
      remove: vi.fn(async () => undefined),
    };
    const controller = new TaskAttachmentsController(service as unknown as TaskAttachmentsService);

    await expect(controller.upload(USER, TASK_ID, REQ)).rejects.toThrow('limit reached');
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('upload отклоняет запрос до чтения multipart, если assertCanUpload бросил ошибку', async () => {
    const service = {
      assertCanUpload: vi.fn(async () => {
        throw new Error('forbidden');
      }),
      upload: vi.fn(),
      remove: vi.fn(),
    };
    const controller = new TaskAttachmentsController(service as unknown as TaskAttachmentsService);

    await expect(controller.upload(USER, TASK_ID, REQ)).rejects.toThrow('forbidden');
    expect(readTaskAttachmentMultipart).not.toHaveBeenCalled();
    expect(service.upload).not.toHaveBeenCalled();
  });

  it('remove делегирует удаление в сервис', async () => {
    const service = {
      upload: vi.fn(),
      remove: vi.fn(async () => undefined),
    };
    const controller = new TaskAttachmentsController(service as unknown as TaskAttachmentsService);

    await expect(controller.remove(USER, TASK_ID, ATT_ID)).resolves.toBeUndefined();
    expect(service.remove).toHaveBeenCalledWith(USER, TASK_ID, ATT_ID);
  });
});
