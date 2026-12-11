// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MentionSuggestionsResponse } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

import { registerComposerInsert, unregisterComposerInsert } from './composer-insert-registry.js';
import { useEntityLinkPickerDialog } from './dialog-stores.js';
import { EntityLinkPickerDialogHost } from './entity-link-picker-dialog.js';

afterEach(() => {
  cleanup();
  useEntityLinkPickerDialog.getState().close();
  apiMock.mockReset();
});

const SUGGESTIONS: MentionSuggestionsResponse = {
  groups: {
    task: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'task',
        title: 'Согласовать АР1',
        snippet: 'Согласовать АР1',
        score: 1,
        match: 'exact',
        reasons: ['recent'],
        sourceCreatedAt: '2026-12-01T10:00:00.000Z',
        meta: {
          number: 42,
          projectId: '33333333-3333-4333-8333-333333333333',
          projectName: 'ЖК Северный',
          deadline: null,
        },
      },
    ],
    letter: [],
    project: [],
    project_node: [],
  },
};

describe('EntityLinkPickerDialogHost — окно «Скрепка → Ссылка» (#1395)', () => {
  it('открывается, показывает сгруппированный список и вставляет чип через composer-insert-registry', async () => {
    apiMock.mockResolvedValueOnce(SUGGESTIONS);
    const insertSpy = vi.fn();
    const target = { captureSelection: vi.fn(), insertEntityLink: insertSpy };
    registerComposerInsert('conv-1', target);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useEntityLinkPickerDialog.getState().open('conv-1', '33333333-3333-4333-8333-333333333333');

    render(
      <QueryClientProvider client={qc}>
        <EntityLinkPickerDialogHost />
      </QueryClientProvider>,
    );

    const item = await screen.findByText('Согласовать АР1');
    fireEvent.click(item);

    await waitFor(() => {
      expect(insertSpy).toHaveBeenCalledWith({
        kind: 'task',
        id: '11111111-1111-4111-8111-111111111111',
        label: 'Согласовать АР1',
      });
    });
    expect(useEntityLinkPickerDialog.getState().request).toBeNull();
    unregisterComposerInsert('conv-1', target);
  });
});
