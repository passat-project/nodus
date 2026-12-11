// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type ProjectDetail } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  openCard: vi.fn(),
  queryState: { data: undefined as ProjectDetail | undefined, isLoading: false, isError: false },
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mocks.openCard,
}));
vi.mock('../api/projects-api.js', () => ({
  useProjectDetail: () => mocks.queryState,
}));

import { ProjectLinkPreview } from './project-link-preview.js';

afterEach(() => {
  cleanup();
  mocks.openCard.mockReset();
  mocks.queryState = { data: undefined, isLoading: false, isError: false };
});

describe('ProjectLinkPreview (#1395)', () => {
  it('рендерит кликабельную инлайн-ссылку и открывает карточку проекта по клику', () => {
    mocks.queryState.data = {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'ЖК Северный',
      code: 'СЕВ-1',
      color: 'sky',
      status: 'active',
      description: 'Жилой комплекс',
      type: { id: 't-1', name: 'Договор' },
      manager: { id: 'u-1', displayName: 'Иванов Иван', avatarUrl: null },
    } as unknown as ProjectDetail;

    render(<ProjectLinkPreview id="33333333-3333-4333-8333-333333333333" />);
    const link = screen.getByRole('link', { name: /ЖК Северный/ });
    fireEvent.click(link);
    expect(mocks.openCard).toHaveBeenCalledWith({
      kind: 'project',
      id: '33333333-3333-4333-8333-333333333333',
    });
  });

  it('показывает нейтральную заглушку при 404 без раскрытия названия', () => {
    mocks.queryState.isError = true;
    render(<ProjectLinkPreview id="33333333-3333-4333-8333-333333333333" />);
    expect(screen.getByText(ui.chat.entityMentions.projectUnavailable)).toBeTruthy();
  });
});
