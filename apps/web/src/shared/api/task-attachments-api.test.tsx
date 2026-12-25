// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorMessages, ui, type TaskAttachment, type TaskDetail } from '@nodus/contracts';

const mockToastError = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

import { ApiError } from '../api-client.js';
import { tasksKeys } from './tasks-keys.js';
import {
  patchTaskDetailAttachment,
  taskAttachmentErrorMessage,
  uploadTaskAttachment,
  useDeleteTaskAttachment,
} from './task-attachments-api.js';

/** Создаёт тестовое вложение задачи. */
function makeAttachment(id: string): TaskAttachment {
  return {
    id,
    fileId: `file-${id}`,
    name: `file-${id}.pdf`,
    mime: 'application/pdf',
    size: 1024,
    previewKind: 'pdf',
    url: `/files/${id}`,
    pdfUrl: null,
    uploadedBy: { id: 'user-1', displayName: 'Мария', avatarUrl: null },
    canDelete: true,
    createdAt: '2026-12-01T10:00:00.000Z',
  };
}

/** Создаёт минимальный TaskDetail для кэша TanStack Query. */
function makeTaskDetail(id: string, attachments: TaskAttachment[]): TaskDetail {
  return {
    id,
    number: 1,
    title: 'Задача',
    attachments,
  } as unknown as TaskDetail;
}

describe('task-attachments-api', () => {
  const originalFetch = globalThis.fetch;
  const originalXhr = globalThis.XMLHttpRequest;

  beforeEach(() => {
    mockToastError.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXhr;
  });

  it('patchTaskDetailAttachment добавляет вложение в кэш и не дублирует существующий id', () => {
    const queryClient = new QueryClient();
    const first = makeAttachment('att-1');
    const second = makeAttachment('att-2');

    // Если в кэше нет задачи — вызов безопасен.
    patchTaskDetailAttachment(queryClient, 'task-1', first);
    expect(queryClient.getQueryData(tasksKeys.detail('task-1'))).toBeUndefined();

    queryClient.setQueryData(tasksKeys.detail('task-1'), makeTaskDetail('task-1', [first]));
    patchTaskDetailAttachment(queryClient, 'task-1', first);
    expect(
      queryClient.getQueryData<TaskDetail>(tasksKeys.detail('task-1'))?.attachments,
    ).toHaveLength(1);

    patchTaskDetailAttachment(queryClient, 'task-1', second);
    expect(
      queryClient
        .getQueryData<TaskDetail>(tasksKeys.detail('task-1'))
        ?.attachments.map((a) => a.id),
    ).toEqual(['att-1', 'att-2']);
    expect(queryClient.getQueryData<TaskDetail>(tasksKeys.detail('task-1'))?.attachmentsCount).toBe(
      2,
    );
  });

  it('patchTaskDetailAttachment обновляет колонку канбана с задачей для счётчика файлов (#1901)', () => {
    const queryClient = new QueryClient();
    const colKey = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:active'] as const;
    queryClient.setQueryData(colKey, {
      items: [{ id: 'task-1', parentId: null }],
      nextCursor: null,
    });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');

    patchTaskDetailAttachment(queryClient, 'task-1', makeAttachment('att-9'));

    expect(spy).toHaveBeenCalledWith({ queryKey: colKey });
  });

  it('taskAttachmentErrorMessage возвращает переводы известных кодов и фолбэк', () => {
    expect(
      taskAttachmentErrorMessage(
        new ApiError('TASK_ATTACHMENT_TOO_LARGE', 'large', 413),
        'fallback',
      ),
    ).toBe(errorMessages.TASK_ATTACHMENT_TOO_LARGE);
    expect(
      taskAttachmentErrorMessage(new ApiError('TASK_ATTACHMENT_LIMIT', 'limit', 409), 'fallback'),
    ).toBe(errorMessages.TASK_ATTACHMENT_LIMIT);
    expect(
      taskAttachmentErrorMessage(
        new ApiError('TASK_CLOSED_ATTACHMENTS', 'closed', 409),
        'fallback',
      ),
    ).toBe(errorMessages.TASK_CLOSED_ATTACHMENTS);
    expect(
      taskAttachmentErrorMessage(new ApiError('UNKNOWN_CODE_XYZ', 'err', 500), 'fallback'),
    ).toBe('fallback');
    expect(taskAttachmentErrorMessage(new Error('network'), 'fallback')).toBe('fallback');
  });

  it('useDeleteTaskAttachment оптимистично удаляет вложение и вызывает onRemoved при успехе', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const att1 = makeAttachment('att-1');
    const att2 = makeAttachment('att-2');
    queryClient.setQueryData(tasksKeys.detail('task-1'), makeTaskDetail('task-1', [att1, att2]));

    let resolveFetch!: (value: Response) => void;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const onRemoved = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useDeleteTaskAttachment('task-1', onRemoved), { wrapper });

    act(() => {
      result.current.mutate({ attachmentId: 'att-1', fileId: 'file-att-1' });
    });

    // Оптимистичное удаление происходит до ответа сервера.
    await waitFor(() => {
      expect(
        queryClient
          .getQueryData<TaskDetail>(tasksKeys.detail('task-1'))
          ?.attachments.map((a) => a.id),
      ).toEqual(['att-2']);
    });

    await act(async () => {
      resolveFetch(new Response(null, { status: 204 }));
    });

    await waitFor(() => {
      expect(onRemoved).toHaveBeenCalledWith('file-att-1');
    });
  });

  it('useDeleteTaskAttachment откатывает кэш и показывает toast.error при ошибке сервера', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const att1 = makeAttachment('att-1');
    queryClient.setQueryData(tasksKeys.detail('task-2'), makeTaskDetail('task-2', [att1]));

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 'TASK_CLOSED_ATTACHMENTS', message: 'closed' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useDeleteTaskAttachment('task-2'), { wrapper });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ attachmentId: 'att-1', fileId: 'file-att-1' }),
      ).rejects.toBeInstanceOf(ApiError);
    });

    expect(
      queryClient
        .getQueryData<TaskDetail>(tasksKeys.detail('task-2'))
        ?.attachments.map((a) => a.id),
    ).toEqual(['att-1']);
    expect(mockToastError).toHaveBeenCalledWith(errorMessages.TASK_CLOSED_ATTACHMENTS);
  });

  it('uploadTaskAttachment шлёт source/batchId до file, прокидывает прогресс и парсит 201 и 409', async () => {
    let sentForm: FormData | null = null;
    let currentXhr: MockXhr | null = null;
    const captureXhr = (xhr: MockXhr, body: FormData) => {
      currentXhr = xhr;
      sentForm = body;
    };

    class MockXhr {
      status = 0;
      responseText = '';
      withCredentials = false;
      upload: { onprogress: ((ev: ProgressEvent) => void) | null } = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open = vi.fn();
      setRequestHeader = vi.fn();
      abort = vi.fn();
      send = vi.fn((body: FormData) => {
        captureXhr(this, body);
      });
    }

    globalThis.XMLHttpRequest = MockXhr as unknown as typeof XMLHttpRequest;

    const created = makeAttachment('att-created');
    const onProgress = vi.fn();
    const file = new File(['hello'], 'plan.pdf', { type: 'application/pdf' });

    const promise201 = uploadTaskAttachment('task-9', file, {
      source: 'card',
      batchId: 'batch-1',
      onProgress,
    });

    expect(sentForm).toBeInstanceOf(FormData);
    expect(Array.from(sentForm!.keys())).toEqual(['source', 'batchId', 'file']);
    expect(sentForm!.get('source')).toBe('card');
    expect(sentForm!.get('batchId')).toBe('batch-1');

    currentXhr!.upload.onprogress?.({
      lengthComputable: true,
      loaded: 50,
      total: 100,
    } as ProgressEvent);
    expect(onProgress).toHaveBeenCalledWith(0.5);

    currentXhr!.status = 201;
    currentXhr!.responseText = JSON.stringify(created);
    currentXhr!.onload?.();
    await expect(promise201).resolves.toEqual(created);

    // Проверка ошибки 409 JSON.
    const promise409 = uploadTaskAttachment('task-9', file, { source: 'create' });
    expect(Array.from(sentForm!.keys())).toEqual(['source', 'file']);
    currentXhr!.status = 409;
    currentXhr!.responseText = JSON.stringify({ code: 'TASK_ATTACHMENT_LIMIT', message: 'limit' });
    currentXhr!.onload?.();

    await expect(promise409).rejects.toMatchObject({
      code: 'TASK_ATTACHMENT_LIMIT',
      status: 409,
    });
    expect(ui.tasks.files.removeError).toBeTruthy();
  });
});
