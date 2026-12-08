// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { api } from '../api-client.js';
import { ArchiveWithUsageDialog, SchemeUsageWarning } from './scheme-usage-warning.js';

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));

const mockedApi = vi.mocked(api);

afterEach(() => {
  cleanup();
  mockedApi.mockReset();
});

describe('SchemeUsageWarning', () => {
  it('показывает состояние загрузки, ошибку и списки ссылающихся схем', () => {
    const { rerender } = render(<SchemeUsageWarning usage={undefined} isLoading />);
    expect(screen.getByText(ui.common.loading)).toBeTruthy();

    rerender(<SchemeUsageWarning usage={undefined} isLoading={false} isError />);
    expect(screen.getByText(ui.projectScheme.scheme.usageLoadError)).toBeTruthy();

    rerender(
      <SchemeUsageWarning
        usage={{
          projectTypes: [{ id: 't1', name: 'Договор' }],
          projects: [{ id: 'p1', name: 'Объект Альфа' }],
        }}
        isLoading={false}
      />,
    );
    expect(screen.getByText('Договор')).toBeTruthy();
    expect(screen.getByText('Объект Альфа')).toBeTruthy();
  });

  it('не рендерит блок, когда ссылок нет и нет ошибки', () => {
    const { container } = render(
      <SchemeUsageWarning usage={{ projectTypes: [], projects: [] }} isLoading={false} />,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('ArchiveWithUsageDialog', () => {
  it('лениво загружает /usage по закрытому типу цели и разрешает подтверждение после успеха', async () => {
    mockedApi.mockResolvedValueOnce({
      projectTypes: [{ id: 't1', name: 'Договор' }],
      projects: [],
    });
    const onConfirm = vi.fn();
    render(
      <ArchiveWithUsageDialog
        open
        entityName="Комплект"
        usageTarget={{ kind: 'node_kind', id: 'kind-1' }}
        pending={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    expect(mockedApi).toHaveBeenCalledWith('/projects/node-kinds/kind-1/usage');
    await waitFor(() => expect(screen.getByText('Договор')).toBeTruthy());

    const confirmBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: ui.projectScheme.scheme.archiveWithUsageConfirmAction,
    });
    expect(confirmBtn.disabled).toBe(false);
    fireEvent.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('блокирует кнопку архивации (fail-closed), если запрос /usage завершился ошибкой', async () => {
    mockedApi.mockRejectedValueOnce(new Error('network error'));
    render(
      <ArchiveWithUsageDialog
        open
        entityName="Задание"
        usageTarget={{ kind: 'process_type', id: 'type-1' }}
        pending={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText(ui.projectScheme.scheme.usageLoadError)).toBeTruthy(),
    );
    const confirmBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: ui.projectScheme.scheme.archiveWithUsageConfirmAction,
    });
    expect(confirmBtn.disabled).toBe(true);
  });
});
