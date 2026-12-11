// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ProjectNodePreview } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openProjectFolderViaBridge: vi.fn(),
  queryState: {
    data: undefined as ProjectNodePreview | undefined,
    isLoading: false,
    isError: false,
  },
}));

vi.mock('../../../shared/lib/card-bridge.js', () => ({
  openProjectFolderViaBridge: (...args: unknown[]) => mocks.openProjectFolderViaBridge(...args),
}));
vi.mock('../../../shared/api/project-node-preview.js', () => ({
  useProjectNodePreview: () => mocks.queryState,
}));

import { ProjectNodeLinkPreview } from './project-node-link-preview.js';

afterEach(() => {
  cleanup();
  mocks.openProjectFolderViaBridge.mockReset();
  mocks.queryState = { data: undefined, isLoading: false, isError: false };
});

describe('ProjectNodeLinkPreview (В7 #1395)', () => {
  it('открывает карточку проекта на «Структуре» с раскрытой панелью свойств папки', () => {
    mocks.queryState.data = {
      id: '44444444-4444-4444-8444-444444444444',
      projectId: '33333333-3333-4333-8333-333333333333',
      projectName: 'ЖК Северный',
      name: 'Раздел АР',
      code: 'АР',
      kindName: 'Комплект',
      kindIcon: 'folder',
      kindColor: 'blue',
      parentName: 'Очередь 1',
    };

    render(<ProjectNodeLinkPreview id="44444444-4444-4444-8444-444444444444" />);
    const link = screen.getByRole('link', { name: /АР Раздел АР/ });
    fireEvent.click(link);
    expect(mocks.openProjectFolderViaBridge).toHaveBeenCalledWith(
      '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444',
    );
  });

  it('показывает нейтральную заглушку при 404 без утечки имени папки', () => {
    mocks.queryState.isError = true;
    render(<ProjectNodeLinkPreview id="44444444-4444-4444-8444-444444444444" />);
    expect(screen.getByText(ui.chat.entityMentions.projectNodeUnavailable)).toBeTruthy();
  });
});
