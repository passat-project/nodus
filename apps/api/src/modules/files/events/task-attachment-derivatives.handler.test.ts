import { TASK_EVENTS, type DomainEvent, type TaskAttachmentAddedPayload } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { DerivativesQueue } from '../derivatives/derivatives.queue.js';
import type { DerivativesService } from '../derivatives/derivatives.service.js';
import type { FilesRepository } from '../files.repository.js';
import { TaskAttachmentDerivativesHandler } from './task-attachment-derivatives.handler.js';

const FILE_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const ATT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

/** Собирает доменное событие добавления вложения для тестов производного PDF. */
function makeAddedEvent(
  payload: Partial<TaskAttachmentAddedPayload>,
): DomainEvent<TaskAttachmentAddedPayload> {
  return {
    id: '99999999-9999-4999-8999-999999999999',
    type: TASK_EVENTS.ATTACHMENT_ADDED,
    actorId: ACTOR_ID,
    createdAt: '2026-12-15T10:00:00.000Z',
    payload: {
      taskId: TASK_ID,
      number: 1,
      audience: [ACTOR_ID],
      attachmentId: ATT_ID,
      fileId: FILE_ID,
      name: 'smeta.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 1024,
      ...payload,
    },
  };
}

describe('TaskAttachmentDerivativesHandler (#495)', () => {
  it('ставит задачу генерации PDF для офисного кандидата', async () => {
    const files = {
      findById: vi.fn(async () => ({ id: FILE_ID, name: 'smeta.docx', version: 3 })),
    };
    const derivatives = { shouldGeneratePdf: vi.fn(() => true) };
    const queue = { enqueuePdf: vi.fn(async () => undefined) };
    const handler = new TaskAttachmentDerivativesHandler(
      files as unknown as FilesRepository,
      derivatives as unknown as DerivativesService,
      queue as unknown as DerivativesQueue,
    );

    await handler.handle(makeAddedEvent({}));

    expect(files.findById).toHaveBeenCalledWith(FILE_ID);
    expect(derivatives.shouldGeneratePdf).toHaveBeenCalledWith('smeta.docx');
    expect(queue.enqueuePdf).toHaveBeenCalledWith(FILE_ID, 3);
  });

  it('ничего не делает для неофисного файла (.png)', async () => {
    const files = { findById: vi.fn(async () => ({ id: FILE_ID, name: 'photo.png', version: 1 })) };
    const derivatives = { shouldGeneratePdf: vi.fn(() => false) };
    const queue = { enqueuePdf: vi.fn(async () => undefined) };
    const handler = new TaskAttachmentDerivativesHandler(
      files as unknown as FilesRepository,
      derivatives as unknown as DerivativesService,
      queue as unknown as DerivativesQueue,
    );

    await handler.handle(makeAddedEvent({ name: 'photo.png' }));

    expect(derivatives.shouldGeneratePdf).toHaveBeenCalledWith('photo.png');
    expect(queue.enqueuePdf).not.toHaveBeenCalled();
  });

  it('ничего не делает при отсутствии fileId или записи файла в БД', async () => {
    const files = { findById: vi.fn(async () => null) };
    const derivatives = { shouldGeneratePdf: vi.fn(() => true) };
    const queue = { enqueuePdf: vi.fn(async () => undefined) };
    const handler = new TaskAttachmentDerivativesHandler(
      files as unknown as FilesRepository,
      derivatives as unknown as DerivativesService,
      queue as unknown as DerivativesQueue,
    );

    await handler.handle(makeAddedEvent({ fileId: '' }));
    expect(files.findById).not.toHaveBeenCalled();

    await handler.handle(makeAddedEvent({ fileId: FILE_ID }));
    expect(files.findById).toHaveBeenCalledWith(FILE_ID);
    expect(derivatives.shouldGeneratePdf).not.toHaveBeenCalled();
    expect(queue.enqueuePdf).not.toHaveBeenCalled();
  });
});
