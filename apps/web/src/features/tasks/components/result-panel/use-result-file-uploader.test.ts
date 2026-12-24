// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskAttachment, TaskResultFile } from '@nodus/contracts';

import { useResultFileUploader } from './use-result-file-uploader.js';

type UploadFn = (
  taskId: string,
  file: File,
  opts: { source: string; onProgress?: (p: number) => void; signal?: AbortSignal },
) => Promise<TaskAttachment>;
type DeleteFn = (taskId: string, attachmentId: string) => Promise<void>;

const mockUpload = vi.fn<UploadFn>();
const mockDelete = vi.fn<DeleteFn>(async () => void 0);

vi.mock('../../../../shared/api/task-attachments-api.js', () => ({
  uploadTaskAttachment: (...args: Parameters<UploadFn>) => mockUpload(...args),
  deleteTaskAttachment: (...args: Parameters<DeleteFn>) => mockDelete(...args),
  taskAttachmentErrorMessage: (_err: unknown, fallback: string) => fallback,
}));

const EXISTING_FILE: TaskResultFile = {
  id: '11111111-1111-4111-8111-111111111111',
  fileId: '22222222-2222-4222-8222-222222222222',
  name: 'existing.pdf',
  mime: 'application/pdf',
  size: 1024,
  previewKind: 'pdf',
  url: '/signed/existing',
  pdfUrl: null,
};

const UPLOADED_ATT: TaskAttachment = {
  id: '33333333-3333-4333-8333-333333333333',
  fileId: '44444444-4444-4444-8444-444444444444',
  name: 'new.png',
  mime: 'image/png',
  size: 2048,
  previewKind: 'image',
  url: '/signed/new',
  pdfUrl: null,
  uploadedBy: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  canDelete: true,
  createdAt: '2026-12-24T12:00:00.000Z',
};

describe('useResultFileUploader (#1848)', () => {
  beforeEach(() => {
    mockUpload.mockReset();
    mockDelete.mockClear();
  });

  it('загружает файлы с source=result, добавляет их как ephemeral и подчищает на remove/cancel', async () => {
    mockUpload.mockImplementation(
      async (
        _taskId: string,
        _file: File,
        opts: { source: string; onProgress?: (p: number) => void },
      ) => {
        expect(opts.source).toBe('result');
        opts.onProgress?.(0.5);
        return UPLOADED_ATT;
      },
    );

    const { result } = renderHook(() => useResultFileUploader('task-1', true, [EXISTING_FILE]));
    expect(result.current.files).toHaveLength(1);

    const file = new File(['hello'], 'new.png', { type: 'image/png' });
    act(() => {
      result.current.uploadFiles([file]);
    });

    await waitFor(() => expect(result.current.files).toHaveLength(2));
    expect(result.current.files[1]).toMatchObject({
      fileId: UPLOADED_ATT.fileId,
      ephemeral: true,
    });

    // Удаление свежезагруженного файла удаляет его с сервера; сохранённый ранее — только из списка формы.
    act(() => {
      result.current.removeFile(result.current.files[1]!);
    });
    expect(mockDelete).toHaveBeenCalledWith('task-1', UPLOADED_ATT.id);
    expect(result.current.files).toHaveLength(1);

    mockDelete.mockClear();
    act(() => {
      result.current.removeFile(result.current.files[0]!);
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(result.current.files).toHaveLength(0);
  });

  it('abortAndCleanup удаляет несохранённые ephemeral-файлы при отмене формы', async () => {
    mockUpload.mockResolvedValueOnce(UPLOADED_ATT);
    const { result } = renderHook(() => useResultFileUploader('task-1', true, []));

    act(() => {
      result.current.uploadFiles([new File(['data'], 'new.png', { type: 'image/png' })]);
    });
    await waitFor(() => expect(result.current.files).toHaveLength(1));

    act(() => {
      result.current.abortAndCleanup();
    });
    expect(mockDelete).toHaveBeenCalledWith('task-1', UPLOADED_ATT.id);
  });

  it('при размонтировании без сохранения удаляет ephemeral-файлы, а после markCommitted сохраняет их (#1848)', async () => {
    mockUpload.mockResolvedValue(UPLOADED_ATT);

    const first = renderHook(() => useResultFileUploader('task-1', true, []));
    act(() => {
      first.result.current.uploadFiles([new File(['a'], 'new.png', { type: 'image/png' })]);
    });
    await waitFor(() => expect(first.result.current.files).toHaveLength(1));
    first.unmount();
    expect(mockDelete).toHaveBeenCalledWith('task-1', UPLOADED_ATT.id);

    mockDelete.mockClear();
    const second = renderHook(() => useResultFileUploader('task-1', true, []));
    act(() => {
      second.result.current.uploadFiles([new File(['b'], 'new.png', { type: 'image/png' })]);
    });
    await waitFor(() => expect(second.result.current.files).toHaveLength(1));
    act(() => {
      second.result.current.markCommitted();
    });
    second.unmount();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
