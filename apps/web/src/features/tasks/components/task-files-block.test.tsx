// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TASK_ATTACHMENT_LIMITS, ui, type TaskAttachment, type TaskDetail } from '@nodus/contracts';

import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import { demoTasks, taskDetailOf } from '../../../shared/mocks/data/tasks.js';
import { shouldRenderImageThumb, TaskFilesBlock } from './task-files-block.js';

afterEach(() => {
  cleanup();
});

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Иван Петров',
  avatarUrl: null,
  status: 'active' as const,
};

function makeAttachment(over: Partial<TaskAttachment> = {}): TaskAttachment {
  return {
    id: '41000000-0000-4000-8000-000000000001',
    fileId: '42000000-0000-4000-8000-000000000001',
    name: 'Фасад.png',
    mime: 'image/png',
    size: 512_000,
    previewKind: 'image',
    url: 'https://example.local/thumb.png',
    pdfUrl: null,
    uploadedBy: USER,
    canDelete: true,
    createdAt: '2026-12-15T10:00:00.000Z',
    ...over,
  };
}

function makeTask(over: Partial<TaskDetail> = {}): TaskDetail {
  const base = taskDetailOf(demoTasks[0]!);
  return {
    ...base,
    attachments: [],
    access: {
      ...base.access,
      canUploadAttachments: true,
      canDeleteAnyAttachment: true,
    },
    ...over,
  };
}

function renderBlock(task: TaskDetail, onOpen = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ViewerHostProvider open={onOpen}>
        <TaskFilesBlock task={task} uploads={[]} onPickFiles={vi.fn()} />
      </ViewerHostProvider>
    </QueryClientProvider>,
  );
}

describe('TaskFilesBlock (#495)', () => {
  it('не рендерится при 0 файлах и отсутствии права загрузки', () => {
    const task = makeTask({
      attachments: [],
      access: {
        canEdit: false,
        canEditCustomFields: false,
        canDelegate: false,
        delegateAsObserver: false,
        canManageParticipants: false,
        canLogTime: false,
        canEditChecklist: false,
        canCheck: false,
        canCreateSubtask: false,
        canDelete: false,
        canUploadAttachments: false,
        canDeleteAnyAttachment: false,
      },
    });
    const { container } = renderBlock(task);
    expect(container.firstChild).toBeNull();
  });

  it('показывает тихую кнопку «Прикрепить файл» при 0 файлах и праве загрузки', () => {
    renderBlock(makeTask({ attachments: [] }));
    expect(screen.getByRole('button', { name: ui.tasks.files.attach })).toBeTruthy();
  });

  it('фото ≤10 МБ рендерит миниатюру <img>, а фото >10 МБ — только иконку (Review Focus #5)', () => {
    const smallImg = makeAttachment({
      id: '41000000-0000-4000-8000-000000000011',
      name: 'Малое.png',
      size: 2 * 1024 * 1024,
    });
    const hugeImg = makeAttachment({
      id: '41000000-0000-4000-8000-000000000012',
      fileId: '42000000-0000-4000-8000-000000000012',
      name: 'Огромное.png',
      size: TASK_ATTACHMENT_LIMITS.imageThumbMaxBytes + 1,
    });

    expect(shouldRenderImageThumb(smallImg)).toBe(true);
    expect(shouldRenderImageThumb(hugeImg)).toBe(false);

    const { container } = renderBlock(makeTask({ attachments: [smallImg, hugeImg] }));
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute('src')).toBe('https://example.local/thumb.png');
  });

  it('клик по плитке открывает файл в просмотрщике, кнопка удаления видна только при canDelete', () => {
    const onOpen = vi.fn();
    const readonlyFile = makeAttachment({
      id: '41000000-0000-4000-8000-000000000021',
      name: 'Чужой.pdf',
      mime: 'application/pdf',
      previewKind: 'pdf',
      canDelete: false,
    });
    renderBlock(makeTask({ attachments: [readonlyFile] }), onOpen);

    fireEvent.click(screen.getByRole('button', { name: 'Чужой.pdf' }));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: readonlyFile.fileId, name: 'Чужой.pdf' }),
    );
    expect(
      screen.queryByRole('button', { name: `${ui.tasks.files.remove}: Чужой.pdf` }),
    ).toBeNull();
  });
});
