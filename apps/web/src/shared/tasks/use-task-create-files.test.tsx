// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskListItem } from '@nodus/contracts';

const mockUploadTaskAttachment = vi.fn();

vi.mock('../api/task-attachments-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/task-attachments-api.js')>();
  return {
    ...actual,
    uploadTaskAttachment: (...args: unknown[]) => mockUploadTaskAttachment(...args),
  };
});

import { ApiError } from '../api-client.js';
import { useTaskCreateFiles } from './use-task-create-files.js';

/** Создаёт минимальный объект задачи для проверки прикрепления файлов после создания. */
function makeCreatedTask(id = 'task-1'): TaskListItem {
  return {
    id,
    number: 101,
    title: 'Проверить документацию',
  } as TaskListItem;
}

/** Создаёт тестовый файл нужного размера и MIME-типа без выделения буфера в памяти. */
function makeSizedFile(name: string, type: string, size: number): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

describe('useTaskCreateFiles', () => {
  const createObjectUrlSpy = vi.fn();
  const revokeObjectUrlSpy = vi.fn();
  let originalCreateObjectUrl: typeof URL.createObjectURL | undefined;
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL | undefined;

  beforeEach(() => {
    mockUploadTaskAttachment.mockReset();
    createObjectUrlSpy.mockReset();
    revokeObjectUrlSpy.mockReset();
    let seq = 0;
    createObjectUrlSpy.mockImplementation(() => `blob:preview-${++seq}`);
    originalCreateObjectUrl = URL.createObjectURL;
    originalRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = createObjectUrlSpy;
    URL.revokeObjectURL = revokeObjectUrlSpy;
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectUrl as typeof URL.createObjectURL;
    URL.revokeObjectURL = originalRevokeObjectUrl as typeof URL.revokeObjectURL;
  });

  it('addFiles принимает валидные файлы, создаёт ObjectURL для фото ≤10 МБ и отклоняет >200 МБ', () => {
    const { result } = renderHook(() => useTaskCreateFiles());

    const docFile = makeSizedFile('spec.pdf', 'application/pdf', 1024);
    const photoFile = makeSizedFile('photo.png', 'image/png', 512);
    const hugeFile = makeSizedFile(
      'archive.zip',
      'application/zip',
      TASK_ATTACHMENT_LIMITS.maxFileBytes + 1,
    );

    act(() => {
      result.current.addFiles([]);
      result.current.addFiles([docFile, photoFile, hugeFile]);
    });

    expect(result.current.files).toHaveLength(2);
    expect(result.current.files[0]?.previewUrl).toBeNull();
    expect(result.current.files[1]?.previewUrl).toBe('blob:preview-1');
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(result.current.inlineError).toBe(`archive.zip: ${ui.tasks.files.tooLarge}`);
  });

  it('addFiles обрезает очередь по лимиту в 20 файлов и ставит inlineError', () => {
    const { result } = renderHook(() => useTaskCreateFiles());
    const batch = Array.from({ length: TASK_ATTACHMENT_LIMITS.maxFiles + 3 }, (_, index) =>
      makeSizedFile(`file-${index}.txt`, 'text/plain', 10),
    );

    act(() => {
      result.current.addFiles(batch);
    });

    expect(result.current.files).toHaveLength(TASK_ATTACHMENT_LIMITS.maxFiles);
    expect(result.current.inlineError).toBe(ui.tasks.files.limitReached);
  });

  it('removeFile удаляет файл и освобождает его ObjectURL', () => {
    const { result } = renderHook(() => useTaskCreateFiles());
    const photo = makeSizedFile('img.jpg', 'image/jpeg', 256);

    act(() => {
      result.current.addFiles([photo]);
    });
    const localId = result.current.files[0]!.localId;

    act(() => {
      result.current.removeFile(localId);
    });

    expect(result.current.files).toHaveLength(0);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:preview-1');
    expect(result.current.inlineError).toBeNull();
  });

  it('uploadToTask загружает пачку с прогрессом и переводит файлы в done', async () => {
    const task = makeCreatedTask();
    mockUploadTaskAttachment.mockImplementation(
      async (
        _taskId: string,
        _file: File,
        options: { onProgress?: (fraction: number) => void },
      ) => {
        options.onProgress?.(0.5);
        return { id: 'att-1' };
      },
    );

    const { result } = renderHook(() => useTaskCreateFiles());
    act(() => {
      result.current.addFiles([
        makeSizedFile('a.pdf', 'application/pdf', 100),
        makeSizedFile('b.pdf', 'application/pdf', 200),
      ]);
    });

    let ok = false;
    await act(async () => {
      ok = await result.current.uploadToTask(task);
    });

    expect(ok).toBe(true);
    expect(result.current.createdTask).toEqual(task);
    expect(result.current.uploading).toBe(false);
    expect(result.current.hadUploadFailure).toBe(false);
    expect(result.current.files.every((f) => f.status === 'done' && f.progress === 100)).toBe(true);
    expect(mockUploadTaskAttachment).toHaveBeenCalledWith(
      task.id,
      expect.any(File),
      expect.objectContaining({ source: 'create', onProgress: expect.any(Function) }),
    );
  });

  it('uploadToTask при частичном сбое сохраняет createdTask и при повторе докачивает только упавшие', async () => {
    const task = makeCreatedTask('task-partial');
    mockUploadTaskAttachment
      .mockResolvedValueOnce({ id: 'att-ok' })
      .mockRejectedValueOnce(new ApiError('TASK_ATTACHMENT_LIMIT', 'limit', 409));

    const { result } = renderHook(() => useTaskCreateFiles());
    act(() => {
      result.current.addFiles([
        makeSizedFile('ok.pdf', 'application/pdf', 100),
        makeSizedFile('fail.pdf', 'application/pdf', 100),
      ]);
    });

    let firstAttempt = true;
    await act(async () => {
      firstAttempt = await result.current.uploadToTask(task);
    });

    expect(firstAttempt).toBe(false);
    expect(result.current.createdTask).toEqual(task);
    expect(result.current.hadUploadFailure).toBe(true);
    expect(result.current.files[0]?.status).toBe('done');
    expect(result.current.files[1]?.status).toBe('error');
    expect(result.current.files[1]?.error).toBeTruthy();

    // Повторный вызов докачивает только упавший файл.
    mockUploadTaskAttachment.mockResolvedValueOnce({ id: 'att-retried' });
    let secondAttempt = false;
    await act(async () => {
      secondAttempt = await result.current.uploadToTask(task);
    });

    expect(secondAttempt).toBe(true);
    expect(result.current.hadUploadFailure).toBe(false);
    expect(mockUploadTaskAttachment).toHaveBeenCalledTimes(3);
    expect(result.current.files[1]?.status).toBe('done');
  });

  it('reset очищает очередь и освобождает ObjectURL', () => {
    const { result, unmount } = renderHook(() => useTaskCreateFiles());
    act(() => {
      result.current.addFiles([makeSizedFile('pic.png', 'image/png', 128)]);
    });

    act(() => {
      result.current.reset();
    });

    expect(result.current.files).toEqual([]);
    expect(result.current.createdTask).toBeNull();
    expect(result.current.inlineError).toBeNull();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:preview-1');

    // После повторного добавления при размонтировании тоже освобождает ObjectURL.
    act(() => {
      result.current.addFiles([makeSizedFile('pic2.png', 'image/png', 128)]);
    });
    unmount();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:preview-2');
  });
});
