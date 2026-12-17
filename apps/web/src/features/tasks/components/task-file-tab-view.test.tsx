// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type OfficeSession, type OfficeVersionList, type TaskDetail } from '@nodus/contracts';

const mockUseViewerRoute = vi.fn();
const mockUseOfficeSession = vi.fn();
const mockUseOfficeVersions = vi.fn();
const mockUseIsMobile = vi.fn();
const mockFileViewerBody = vi.fn();

vi.mock('../../../shared/files/file-viewer-body.js', () => ({
  useViewerRoute: (...args: unknown[]) => mockUseViewerRoute(...args),
  FileViewerBody: (props: {
    target: unknown;
    mode?: 'view' | 'edit';
    version?: number | null;
    onEngineError?: () => void;
  }) => {
    mockFileViewerBody(props);
    return (
      <div
        data-testid="file-viewer-body"
        data-mode={props.mode ?? 'view'}
        data-version={props.version ?? 'latest'}
      />
    );
  },
}));

vi.mock('../../../shared/files/api.js', () => ({
  useOfficeSession: (...args: unknown[]) => mockUseOfficeSession(...args),
  useOfficeVersions: (...args: unknown[]) => mockUseOfficeVersions(...args),
}));

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

import type { ViewerTarget } from '../../../shared/files/viewer-store.js';
import { TaskFileTabView } from './task-file-tab-view.js';

/** Создаёт карточку задачи с нужным системным состоянием стадии. */
function makeTask(systemState: 'backlog' | 'in_progress' | 'closed' = 'in_progress'): TaskDetail {
  return {
    id: 'task-1',
    number: 10,
    title: 'Согласование договора',
    stage: {
      id: 'stage-1',
      name: systemState === 'closed' ? 'Закрыта' : 'В работе',
      color: 'blue',
      systemState,
      order: 1,
    },
  } as unknown as TaskDetail;
}

const TARGET: ViewerTarget = {
  fileId: 'file-docx-1',
  name: 'Договор.docx',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 16_384,
  url: '/files/file-docx-1',
  previewKind: 'office',
};

const VERSIONS: OfficeVersionList = {
  items: [
    {
      version: 2,
      size: 16_384,
      mime: TARGET.mime,
      createdAt: '2026-12-02T12:00:00.000Z',
      url: '/files/file-docx-1?v=2',
    },
    {
      version: 1,
      size: 12_288,
      mime: TARGET.mime,
      createdAt: '2026-12-01T10:00:00.000Z',
      url: '/files/file-docx-1?v=1',
    },
  ],
};

describe('TaskFileTabView', () => {
  beforeEach(() => {
    mockUseIsMobile.mockReturnValue(false);
    mockUseViewerRoute.mockReturnValue({ kind: 'office' });
    mockUseOfficeVersions.mockReturnValue({ data: VERSIONS });
    mockUseOfficeSession.mockReturnValue({
      data: { canEdit: true, version: 2 } as Partial<OfficeSession>,
    });
    mockFileViewerBody.mockReset();
  });

  afterEach(cleanup);

  it('переключает режим «Редактировать» ↔ «Просмотр» и прокидывает mode в FileViewerBody', () => {
    render(<TaskFileTabView task={makeTask('in_progress')} target={TARGET} />);

    const viewer = screen.getByTestId('file-viewer-body');
    expect(viewer.getAttribute('data-mode')).toBe('view');

    const editBtn = screen.getByRole('button', { name: ui.tasks.files.editDocument });
    fireEvent.click(editBtn);

    expect(screen.getByTestId('file-viewer-body').getAttribute('data-mode')).toBe('edit');
    expect(mockUseOfficeSession).toHaveBeenLastCalledWith(
      TARGET.fileId,
      'edit',
      true,
      null,
      'light',
    );

    const viewBtn = screen.getByRole('button', { name: ui.tasks.files.viewDocument });
    fireEvent.click(viewBtn);

    expect(screen.getByTestId('file-viewer-body').getAttribute('data-mode')).toBe('view');
    expect(screen.getByRole('button', { name: ui.tasks.files.editDocument })).toBeTruthy();
  });

  it('открывает поповер «История версий», выбирает v1 и возвращается «К актуальной v2»', () => {
    render(<TaskFileTabView task={makeTask('in_progress')} target={TARGET} />);

    const versionsTrigger = screen.getByRole('button', {
      name: `${ui.tasks.files.versionsTitle} (${ui.tasks.files.versionPrefix}2)`,
    });
    fireEvent.click(versionsTrigger);

    expect(screen.getByText(ui.tasks.files.versionsTitle)).toBeTruthy();
    expect(screen.getByText(ui.tasks.files.versionCurrent)).toBeTruthy();
    expect(screen.getByText(`${ui.tasks.files.versionPrefix}1`)).toBeTruthy();

    // Выбираем архивную версию v1.
    const v1Button = screen.getByText(`${ui.tasks.files.versionPrefix}1`).closest('button')!;
    fireEvent.click(v1Button);

    expect(mockUseOfficeSession).toHaveBeenLastCalledWith(TARGET.fileId, 'view', true, 1, 'light');
    expect(screen.getByTestId('file-viewer-body').getAttribute('data-version')).toBe('1');
    expect(screen.queryByRole('button', { name: ui.tasks.files.editDocument })).toBeNull();

    // Возвращаемся к актуальной версии v2.
    const backBtn = screen.getByRole('button', {
      name: `${ui.tasks.files.backToLatestVersion} ${ui.tasks.files.versionPrefix}2`,
    });
    fireEvent.click(backBtn);

    expect(mockUseOfficeSession).toHaveBeenLastCalledWith(
      TARGET.fileId,
      'view',
      true,
      null,
      'light',
    );
    expect(screen.getByTestId('file-viewer-body').getAttribute('data-version')).toBe('latest');
    expect(screen.getByRole('button', { name: ui.tasks.files.editDocument })).toBeTruthy();
  });

  it('скрывает кнопку редактирования при systemState: "closed" и сбрасывает активный edit', () => {
    const { rerender } = render(<TaskFileTabView task={makeTask('in_progress')} target={TARGET} />);

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.files.editDocument }));
    expect(screen.getByTestId('file-viewer-body').getAttribute('data-mode')).toBe('edit');

    rerender(<TaskFileTabView task={makeTask('closed')} target={TARGET} />);

    expect(screen.queryByRole('button', { name: ui.tasks.files.editDocument })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.tasks.files.viewDocument })).toBeNull();
    expect(screen.getByTestId('file-viewer-body').getAttribute('data-mode')).toBe('view');
  });
});
