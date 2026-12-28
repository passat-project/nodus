// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_ATTACHMENT_LIMITS, ui } from '@nodus/contracts';

import { formatBytes } from '../lib/format.js';
import {
  TaskCreateFilesStrip,
  makePendingCreateFile,
  revokePendingCreateFiles,
  type PendingCreateFile,
} from './task-create-files.js';
import { TaskFileTile, extractFileExtensionBadge, formatMiddleFilename } from './task-file-tile.js';

/** Создаёт файл нужного размера без выделения большого буфера в памяти. */
function makeFile(name: string, type: string, size = 1024): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

/** Создаёт элемент черновой очереди для TaskCreateFilesStrip. */
function makePending(
  localId: string,
  name: string,
  mime: string,
  overrides: Partial<PendingCreateFile> = {},
): PendingCreateFile {
  return {
    localId,
    file: makeFile(name, mime, 2048),
    previewUrl: null,
    status: 'pending',
    progress: 0,
    ...overrides,
  };
}

describe('task-create-files и task-file-tile', () => {
  const createUrlSpy = vi.fn();
  const revokeUrlSpy = vi.fn();
  let origCreate: typeof URL.createObjectURL;
  let origRevoke: typeof URL.revokeObjectURL;

  beforeEach(() => {
    createUrlSpy.mockReset();
    revokeUrlSpy.mockReset();
    createUrlSpy.mockReturnValue('blob:thumb-1');
    origCreate = URL.createObjectURL;
    origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createUrlSpy;
    URL.revokeObjectURL = revokeUrlSpy;
  });

  afterEach(() => {
    cleanup();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  });

  it('makePendingCreateFile и revokePendingCreateFiles управляют ObjectURL только для фото ≤10 МБ', () => {
    const smallImg = makePendingCreateFile(makeFile('pic.png', 'image/png', 1024));
    const hugeImg = makePendingCreateFile(
      makeFile('big.png', 'image/png', TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes + 1),
    );
    const pdf = makePendingCreateFile(makeFile('doc.pdf', 'application/pdf', 1024));

    expect(smallImg.previewUrl).toBe('blob:thumb-1');
    expect(hugeImg.previewUrl).toBeNull();
    expect(pdf.previewUrl).toBeNull();

    revokePendingCreateFiles([smallImg, hugeImg, pdf]);
    expect(revokeUrlSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:thumb-1');
  });

  it('утилиты форматирования имени и бейджа расширения корректно обрабатывают граничные случаи', () => {
    expect(extractFileExtensionBadge('чертеж.dwg')).toBe('DWG');
    expect(extractFileExtensionBadge('без_расширения')).toBe('ФАЙЛ');
    expect(extractFileExtensionBadge('оченьдлинное.extension')).toBe('ФАЙЛ');

    expect(formatMiddleFilename('short.pdf', 20)).toEqual({ base: 'short', ext: '.pdf' });
    const truncated = formatMiddleFilename('ОченьДлинноеНазваниеПроектаИтоговое.docx', 16);
    expect(truncated.ext).toBe('.docx');
    expect(truncated.base).toContain('…');
  });

  it('TaskCreateFilesStrip при пустом списке и без ошибки возвращает null', () => {
    const { container } = render(
      <TaskCreateFilesStrip
        files={[]}
        inlineError={null}
        partialTaskCreated={false}
        uploading={false}
        onRemove={vi.fn()}
        onRetryFailed={vi.fn()}
        onOpenCreatedTask={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('TaskCreateFilesStrip рендерит разные типы файлов, статусы, embedded, inlineError и панель частичного сбоя', () => {
    const onAddFiles = vi.fn();
    const onRemove = vi.fn();
    const onRetryFailed = vi.fn();
    const onOpenCreatedTask = vi.fn();

    const files: PendingCreateFile[] = [
      makePending('1', 'spec.pdf', 'application/pdf'),
      makePending(
        '2',
        'plan.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
      makePending('3', 'budget.xlsx', 'application/vnd.ms-excel'),
      makePending('4', 'bundle.zip', 'application/zip'),
      makePending('5', 'clip.mp4', 'video/mp4'),
      makePending('6', 'photo.jpg', 'image/jpeg', { previewUrl: 'blob:photo' }),
      makePending('7', 'up.txt', 'text/plain', { status: 'uploading', progress: 42 }),
      makePending('8', 'bad.bin', 'application/octet-stream', {
        status: 'error',
        error: 'Сбой сети',
      }),
    ];

    const { container } = render(
      <TaskCreateFilesStrip
        files={files}
        inlineError="Превышен лимит"
        partialTaskCreated
        uploading={false}
        embedded
        onAddFiles={onAddFiles}
        onRemove={onRemove}
        onRetryFailed={onRetryFailed}
        onOpenCreatedTask={onOpenCreatedTask}
      />,
    );

    const root = container.querySelector('[data-slot="task-create-files"]') as HTMLElement;
    expect(root.className).toContain('pt-1');
    expect(screen.getByText('42%')).toBeTruthy();
    expect(screen.getByText('Превышен лимит')).toBeTruthy();
    expect(screen.getByText(ui.tasks.files.partialCreateError)).toBeTruthy();

    const thumbImg = container.querySelector('img[src="blob:photo"]');
    expect(thumbImg).toBeTruthy();
    const errorTile = container.querySelector('[data-state="error"]');
    expect(errorTile).toBeTruthy();

    // Выбор файла через скрытый input.
    expect(screen.getByRole('button', { name: ui.tasks.files.addMore })).toBeTruthy();
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const extraFile = makeFile('extra.pdf', 'application/pdf');
    fireEvent.change(input, { target: { files: [extraFile] } });
    expect(onAddFiles).toHaveBeenCalledWith([extraFile]);

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.files.retry }));
    expect(onRetryFailed).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.files.openTask }));
    expect(onOpenCreatedTask).toHaveBeenCalledTimes(1);
  });

  it('во время загрузки после создания задачи показывает спокойный статус без красного двойного «Открыть задачу» (#1969)', () => {
    const files: PendingCreateFile[] = [
      makePending('1', 'spec.pdf', 'application/pdf', { status: 'uploading', progress: 35 }),
    ];

    const { container, rerender } = render(
      <TaskCreateFilesStrip
        files={files}
        inlineError={null}
        partialTaskCreated
        uploading
        onRemove={vi.fn()}
        onRetryFailed={vi.fn()}
        onOpenCreatedTask={vi.fn()}
      />,
    );

    const statusBanner = container.querySelector('[data-slot="task-create-files-uploading"]');
    expect(statusBanner?.textContent).toContain(ui.tasks.files.createdUploading);
    expect(screen.getByText(ui.tasks.files.createdUploading)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(ui.tasks.files.openTask)).toBeNull();
    expect(screen.queryByRole('button', { name: ui.tasks.files.openTask })).toBeNull();

    // После успешного завершения загрузки всех файлов красный блок не появляется.
    rerender(
      <TaskCreateFilesStrip
        files={[makePending('1', 'spec.pdf', 'application/pdf', { status: 'done', progress: 100 })]}
        inlineError={null}
        partialTaskCreated
        uploading={false}
        onRemove={vi.fn()}
        onRetryFailed={vi.fn()}
        onOpenCreatedTask={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-slot="task-create-files-uploading"]')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(ui.tasks.files.openTask)).toBeNull();

    // После частичного сбоя пользователь удалил упавший файл крестиком: остаётся спокойный баннер «Задача создана» + «Открыть задачу».
    const onOpenAfterRemove = vi.fn();
    rerender(
      <TaskCreateFilesStrip
        files={[]}
        inlineError={null}
        partialTaskCreated
        partialUploadFailed
        uploading={false}
        onRemove={vi.fn()}
        onRetryFailed={vi.fn()}
        onOpenCreatedTask={onOpenAfterRemove}
      />,
    );
    const createdBanner = container.querySelector('[data-slot="task-create-files-created"]');
    expect(createdBanner?.textContent).toContain(ui.tasks.created);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.files.openTask }));
    expect(onOpenAfterRemove).toHaveBeenCalledTimes(1);
  });

  it('TaskFileTile обрабатывает клик открытия, удаление × без всплытия и действия меню «⋯»', () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();

    render(
      <TaskFileTile
        name="report.pdf"
        mime="application/pdf"
        sizeBytes={2048}
        thumbUrl={null}
        downloadUrl="/files/report.pdf"
        uploadedByName="Анна Смирнова"
        onOpen={onOpen}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'report.pdf' }));
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: `${ui.tasks.files.remove}: report.pdf` }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);

    // Открываем меню «⋯» с клавиатуры (канонический путь для Radix DropdownMenu в jsdom).
    const menuTrigger = screen.getByRole('button', {
      name: `${ui.tasks.files.moreActions}: report.pdf`,
    });
    fireEvent.keyDown(menuTrigger, { key: 'Enter' });

    expect(screen.getByText(formatBytes(2048))).toBeTruthy();
    expect(screen.getByText('Анна Смирнова')).toBeTruthy();

    const downloadLink = screen.getByRole('menuitem', { name: ui.tasks.files.download });
    expect(downloadLink.getAttribute('href')).toBe('/files/report.pdf');

    fireEvent.click(screen.getByRole('menuitem', { name: ui.tasks.files.open }));
    expect(onOpen).toHaveBeenCalledTimes(2);

    // Повторно открываем меню для проверки пункта «Удалить».
    fireEvent.keyDown(menuTrigger, { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: ui.tasks.files.removeShort }));
    expect(onRemove).toHaveBeenCalledTimes(2);
  });
});
