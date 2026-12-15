// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskAttachment, type TaskDetail } from '@nodus/contracts';

const mockUploadTaskAttachment = vi.fn();
const mockPatchTaskDetailAttachment = vi.fn();
const mockDeleteTaskAttachment = vi.fn();
const mockToastError = vi.fn();
const mockViewerOpen = vi.fn();

vi.mock('../../../shared/api/task-attachments-api.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../shared/api/task-attachments-api.js')>();
  return {
    ...actual,
    uploadTaskAttachment: (...args: unknown[]) => mockUploadTaskAttachment(...args),
    patchTaskDetailAttachment: (...args: unknown[]) => mockPatchTaskDetailAttachment(...args),
    deleteTaskAttachment: (...args: unknown[]) => mockDeleteTaskAttachment(...args),
  };
});

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

vi.mock('../../../shared/files/viewer-host.js', () => ({
  useViewerHost: () => ({ open: mockViewerOpen, embedded: true }),
}));

import { ApiError } from '../../../shared/api-client.js';
import { TaskFilesBlock, useTaskFileUploader } from './task-files-block.js';

/** Создаёт тестовое вложение задачи. */
function makeAttachment(id: string, overrides: Partial<TaskAttachment> = {}): TaskAttachment {
  return {
    id,
    fileId: `file-${id}`,
    name: `doc-${id}.pdf`,
    mime: 'application/pdf',
    size: 2048,
    previewKind: 'pdf',
    url: `/files/file-${id}`,
    pdfUrl: null,
    uploadedBy: { id: 'user-1', displayName: 'Иван Петров', avatarUrl: null },
    canDelete: true,
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

/** Создаёт минимальную карточку задачи для тестов блока файлов. */
function makeTask(
  overrides: { canUploadAttachments?: boolean; attachments?: TaskAttachment[] } = {},
): TaskDetail {
  return {
    id: 'task-42',
    number: 42,
    title: 'Тестовая задача',
    attachments: overrides.attachments ?? [],
    access: {
      canEdit: true,
      canManageParticipants: true,
      canLogTime: true,
      canCheck: true,
      canDelete: false,
      canUploadAttachments: overrides.canUploadAttachments ?? true,
      canDeleteAnyAttachment: true,
    },
  } as unknown as TaskDetail;
}

/** Создаёт файл нужного размера без выделения памяти под содержимое. */
function makeSizedFile(name: string, type: string, size: number): File {
  const file = new File(['data'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

/** Создаёт QueryClient и обёртку QueryClientProvider. */
function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe('useTaskFileUploader и TaskFilesBlock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(cleanup);

  it('uploadFiles игнорирует пустой массив и запрет canUploadAttachments: false', () => {
    const { wrapper } = createWrapper();
    const { result: disabled } = renderHook(
      () => useTaskFileUploader(makeTask({ canUploadAttachments: false })),
      { wrapper },
    );
    const { result: enabled } = renderHook(() => useTaskFileUploader(makeTask()), { wrapper });
    act(() => {
      disabled.current.uploadFiles([makeSizedFile('a.pdf', 'application/pdf', 100)]);
      enabled.current.uploadFiles([]);
    });
    expect(mockUploadTaskAttachment).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('uploadFiles показывает toast.error при файле >200 МБ и при превышении 20 файлов', async () => {
    const { wrapper } = createWrapper();
    const existing = Array.from({ length: TASK_ATTACHMENT_LIMITS.maxFiles - 1 }, (_, i) =>
      makeAttachment(`att-${i}`),
    );
    mockUploadTaskAttachment.mockResolvedValueOnce(makeAttachment('new-1'));
    const { result } = renderHook(() => useTaskFileUploader(makeTask({ attachments: existing })), {
      wrapper,
    });
    act(() => {
      result.current.uploadFiles([
        makeSizedFile(
          'huge.bin',
          'application/octet-stream',
          TASK_ATTACHMENT_LIMITS.maxFileBytes + 1,
        ),
        makeSizedFile('ok.pdf', 'application/pdf', 100),
        makeSizedFile('overflow.pdf', 'application/pdf', 100),
      ]);
    });
    expect(mockToastError).toHaveBeenCalledWith(`huge.bin: ${ui.tasks.files.tooLarge}`);
    expect(mockToastError).toHaveBeenCalledWith(ui.tasks.files.limitReached);
    await waitFor(() => expect(mockUploadTaskAttachment).toHaveBeenCalledTimes(1));
  });

  it('uploadFiles при успехе прокидывает onProgress и вызывает patchTaskDetailAttachment', async () => {
    const { queryClient, wrapper } = createWrapper();
    const created = makeAttachment('created-1');
    let resolveUpload!: (value: TaskAttachment) => void;
    let progressCb: ((fraction: number) => void) | undefined;
    mockUploadTaskAttachment.mockImplementation(
      (_taskId: string, _file: File, options: { onProgress?: (f: number) => void }) => {
        progressCb = options.onProgress;
        return new Promise<TaskAttachment>((resolve) => {
          resolveUpload = resolve;
        });
      },
    );
    const task = makeTask();
    const { result } = renderHook(() => useTaskFileUploader(task), { wrapper });
    act(() => result.current.uploadFiles([makeSizedFile('plan.pdf', 'application/pdf', 500)]));
    expect(result.current.uploads).toHaveLength(1);
    act(() => progressCb?.(0.65));
    expect(result.current.uploads[0]?.progress).toBe(65);
    await act(async () => resolveUpload(created));
    await waitFor(() => expect(result.current.uploads).toHaveLength(0));
    expect(mockPatchTaskDetailAttachment).toHaveBeenCalledWith(queryClient, task.id, created);
  });

  it('uploadFiles при ошибке загрузки показывает toast.error и очищает upload', async () => {
    const { wrapper } = createWrapper();
    mockUploadTaskAttachment.mockRejectedValueOnce(
      new ApiError('TASK_CLOSED_ATTACHMENTS', 'closed', 409),
    );
    const { result } = renderHook(() => useTaskFileUploader(makeTask()), { wrapper });
    act(() => result.current.uploadFiles([makeSizedFile('broken.pdf', 'application/pdf', 100)]));
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('broken.pdf:'));
      expect(result.current.uploads).toHaveLength(0);
    });
  });

  it('TaskFilesBlock при 0 файлов возвращает null без права и кнопку «Прикрепить файл» с правом', () => {
    const { wrapper } = createWrapper();
    const onPickFiles = vi.fn();
    const { container, rerender } = render(
      <TaskFilesBlock
        task={makeTask({ canUploadAttachments: false })}
        uploads={[]}
        onPickFiles={onPickFiles}
      />,
      { wrapper },
    );
    expect(container.firstChild).toBeNull();
    rerender(<TaskFilesBlock task={makeTask()} uploads={[]} onPickFiles={onPickFiles} />);
    expect(screen.getByRole('button', { name: ui.tasks.files.attach })).toBeTruthy();
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const picked = makeSizedFile('note.txt', 'text/plain', 50);
    fireEvent.change(fileInput, { target: { files: [picked] } });
    expect(onPickFiles).toHaveBeenCalledWith([picked]);
  });

  it('TaskFilesBlock рендерит файлы, прогресс загрузок и выбор через скрытый input', () => {
    const { wrapper } = createWrapper();
    const onPickFiles = vi.fn();
    const photoSmall = makeAttachment('img-1', {
      name: 'photo.png',
      mime: 'image/png',
      previewKind: 'image',
      size: 1024,
      url: '/files/photo.png',
    });

    const { container } = render(
      <TaskFilesBlock
        task={makeTask({ attachments: [photoSmall] })}
        uploads={[
          {
            localId: 'up-1',
            taskId: 'task-1',
            name: 'draft.docx',
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: 1200,
            progress: 40,
          },
        ]}
        onPickFiles={onPickFiles}
      />,
      { wrapper },
    );

    expect(screen.getByText(ui.tasks.files.title)).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'photo.png' }));
    expect(mockViewerOpen).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'file-img-1', name: 'photo.png' }),
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const picked = makeSizedFile('more.pdf', 'application/pdf', 200);
    fireEvent.change(fileInput, { target: { files: [picked] } });
    expect(onPickFiles).toHaveBeenCalledWith([picked]);
  });
});
