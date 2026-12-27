import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { syncEditAttachments } from './messages-edit-attachments.js';

/** Unit-тест серверной защиты от текстового редактирования стикер-сообщения (#1916, W1-10-2). */
describe('syncEditAttachments — запрет правки стикера без attachmentIds (#1916)', () => {
  it('возвращает 403 FORBIDDEN даже при правке только текста (без attachmentIds/attachmentRenames)', async () => {
    const tx = {} as TransactionClient;
    const deps = {
      repo: {
        attachmentsFor: vi.fn(async () => [
          { id: 'att-1', fileId: 'f-1', kind: 'sticker', name: 'sticker.webp', mime: 'image/webp' },
        ]),
      },
      attachmentsRepo: {
        syncMessageAttachments: vi.fn(),
        renameMessageAttachments: vi.fn(),
      },
    };

    await expect(
      syncEditAttachments(deps as never, 'm-sticker', 'u-1', { text: 'Новый текст' }, tx),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(deps.attachmentsRepo.syncMessageAttachments).not.toHaveBeenCalled();
  });
});
