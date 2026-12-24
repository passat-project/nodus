import { describe, expect, it, vi } from 'vitest';
import type { ChatMessageBlock } from '@nodus/contracts';

import type { MessageRow } from './message-row.js';
import { hydrateSystemTaskFiles } from './system-task-files-hydrate.helper.js';

const FILE_ALIVE = '11111111-1111-4111-8111-111111111111';
const FILE_DEAD = '22222222-2222-4222-8222-222222222222';

describe('hydrateSystemTaskFiles (#495, Р4)', () => {
  it('подписывает живые файлы (url + pdfUrl для офиса) и зануляет удалённые только в беседах type=task', async () => {
    const rows = [
      { id: 'm1', conversationId: 'c-task', deletedAt: null } as unknown as MessageRow,
      { id: 'm2', conversationId: 'c-direct', deletedAt: null } as unknown as MessageRow,
    ];
    const blocks: (ChatMessageBlock | null)[] = [
      {
        kind: 'system',
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [
          { fileId: FILE_ALIVE, name: 'Смета.docx' },
          { fileId: FILE_DEAD, name: 'Удалённый.pdf' },
        ],
      },
      {
        kind: 'system',
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [{ fileId: FILE_ALIVE, name: 'Смета.docx' }],
      },
    ];
    const fileReader = {
      refs: vi.fn(async () => [
        {
          id: FILE_ALIVE,
          name: 'Смета.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 2048,
          version: 2,
        },
      ]),
    };
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/signed/${id}?v=2`),
      fileDerivativeUrl: vi.fn((id: string) => `/signed/${id}/pdf`),
    };

    const hydrated = await hydrateSystemTaskFiles(
      rows,
      blocks,
      new Map([
        ['c-task', 'task'],
        ['c-direct', 'direct'],
      ]),
      fileReader as never,
      signedUrls as never,
    );

    const taskBlock = hydrated[0];
    expect(taskBlock?.kind).toBe('system');
    if (taskBlock?.kind === 'system') {
      expect(taskBlock.files?.[0]).toMatchObject({
        fileId: FILE_ALIVE,
        url: `/signed/${FILE_ALIVE}?v=2`,
        pdfUrl: `/signed/${FILE_ALIVE}/pdf`,
        size: 2048,
      });
      expect(taskBlock.files?.[1]).toMatchObject({
        fileId: FILE_DEAD,
        url: null,
        pdfUrl: null,
      });
    }
    // Для не-задачной беседы ссылки не подписываются.
    const directBlock = hydrated[1];
    if (directBlock?.kind === 'system') {
      expect(directBlock.files?.[0]?.url).toBeUndefined();
    }
  });

  it('не оживляет URL для откреплённого от задачи файла, даже если он восстановлен в file_objects, и прокидывает tx', async () => {
    const rows = [{ id: 'm1', conversationId: 'c-task', deletedAt: null } as unknown as MessageRow];
    const blocks: (ChatMessageBlock | null)[] = [
      {
        kind: 'system',
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [{ fileId: FILE_ALIVE, name: 'Откреплённый.pdf' }],
      },
    ];
    const fileReader = {
      refs: vi.fn(async () => [
        {
          id: FILE_ALIVE,
          name: 'Откреплённый.pdf',
          mime: 'application/pdf',
          size: 100,
          version: 1,
        },
      ]),
    };
    const taskChat = {
      liveAttachmentFileIds: vi.fn(async () => new Set<string>()),
    };
    const signedUrls = {
      fileContentUrl: vi.fn(),
      fileDerivativeUrl: vi.fn(),
    };
    const tx = { tag: 'tx-1' } as never;

    const hydrated = await hydrateSystemTaskFiles(
      rows,
      blocks,
      new Map([['c-task', 'task']]),
      fileReader as never,
      signedUrls as never,
      { tx, taskChat: taskChat as never },
    );

    expect(fileReader.refs).toHaveBeenCalledWith([FILE_ALIVE], tx);
    expect(taskChat.liveAttachmentFileIds).toHaveBeenCalledWith([FILE_ALIVE], tx);
    expect(signedUrls.fileContentUrl).not.toHaveBeenCalled();
    const block = hydrated[0];
    if (block?.kind === 'system') {
      expect(block.files?.[0]).toMatchObject({ fileId: FILE_ALIVE, url: null, pdfUrl: null });
    }
  });

  it('гидратирует files[] в системной карточке результата task_result_set (#1848)', async () => {
    const rows = [{ id: 'm1', conversationId: 'c-task', deletedAt: null } as unknown as MessageRow];
    const blocks: (ChatMessageBlock | null)[] = [
      {
        kind: 'system',
        event: 'task_result_set',
        excerpt: 'Готово',
        files: [{ fileId: FILE_ALIVE, name: 'Фото.png' }],
      },
    ];
    const fileReader = {
      refs: vi.fn(async () => [
        { id: FILE_ALIVE, name: 'Фото.png', mime: 'image/png', size: 512, version: 1 },
      ]),
    };
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/signed/${id}`),
      fileDerivativeUrl: vi.fn(),
    };

    const hydrated = await hydrateSystemTaskFiles(
      rows,
      blocks,
      new Map([['c-task', 'task']]),
      fileReader as never,
      signedUrls as never,
    );
    const block = hydrated[0];
    expect(block?.kind).toBe('system');
    if (block?.kind === 'system') {
      expect(block.files?.[0]).toMatchObject({
        fileId: FILE_ALIVE,
        url: `/signed/${FILE_ALIVE}`,
        size: 512,
      });
    }

    // Откреплённый файл в task_result_set не должен получать подписанный URL даже при живом FileObject.
    signedUrls.fileContentUrl.mockClear();
    const detachedHydrated = await hydrateSystemTaskFiles(
      rows,
      blocks,
      new Map([['c-task', 'task']]),
      fileReader as never,
      signedUrls as never,
      { taskChat: { liveAttachmentFileIds: vi.fn(async () => new Set<string>()) } as never },
    );
    expect(signedUrls.fileContentUrl).not.toHaveBeenCalled();
    const detachedBlock = detachedHydrated[0];
    if (detachedBlock?.kind === 'system') {
      expect(detachedBlock.files?.[0]).toMatchObject({
        fileId: FILE_ALIVE,
        url: null,
        pdfUrl: null,
      });
    }
  });
});
