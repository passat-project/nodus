// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const projectsMock = vi.hoisted(() => ({
  items: [
    { id: 'p-secret', visibility: 'secret' },
    { id: 'p-open', visibility: 'open' },
  ],
}));

vi.mock('../../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: projectsMock }),
}));

import { SecretProjectHint } from './secret-project-hint.js';

/**
 * Юнит-тесты подсказки секретного проекта в форме письма (BIZ-06.1).
 */
describe('SecretProjectHint (BIZ-06.1)', () => {
  afterEach(() => cleanup());

  it('показывает подсказку только для секретного проекта и не падает без QueryClient', () => {
    const client = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <SecretProjectHint projectId="p-secret" />
      </QueryClientProvider>,
    );
    expect(screen.getByText(ui.letters.confidential.secretProjectHint)).toBeTruthy();

    rerender(
      <QueryClientProvider client={client}>
        <SecretProjectHint projectId="p-open" />
      </QueryClientProvider>,
    );
    expect(screen.queryByText(ui.letters.confidential.secretProjectHint)).toBeNull();

    // Без провайдера React Query компонент тихо возвращает null.
    const { container } = render(<SecretProjectHint projectId="p-secret" />);
    expect(container.textContent).toBe('');
  });
});
