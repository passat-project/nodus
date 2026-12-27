// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AI_SETTINGS_LIMITS, ui, type AiSettingsResponse } from '@nodus/contracts';

const { mutateAsync, responseRef } = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  responseRef: { current: null as AiSettingsResponse | null },
}));

vi.mock('../api/ai-settings.js', () => ({
  useAiSettingsQuery: () => ({
    data: responseRef.current,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useUpdateAiSettings: () => ({ mutateAsync, isPending: false }),
}));
vi.mock('./ai-provider-models.js', () => ({
  AiProviderModels: () => <div data-testid="provider-models" />,
}));
vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useListToolbar: () => ({ query: '', setQuery: vi.fn(), filters: {}, setFilter: vi.fn() }),
}));
vi.mock('./ai-registry-header.js', () => ({
  AiRegistryHeader: ({ create }: { create: React.ReactNode }) => <div>{create}</div>,
}));
vi.mock('../../../shared/views/data-table.js', () => ({
  DataTable: ({
    rows,
    onOpenRow,
  }: {
    rows: Array<{ id: string; name: string }>;
    onOpenRow: (row: { id: string; name: string }) => void;
  }) => (
    <div>
      {rows.map((row) => (
        <button key={row.id} type="button" onClick={() => onOpenRow(row)}>
          {row.name}
        </button>
      ))}
    </div>
  ),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { AiProvidersSection } from './ai-providers-section.js';

const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  responseRef.current = {
    providers: [
      {
        id: PROVIDER_ID,
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiFormat: 'openai-chat',
        authType: 'bearer',
        hasKey: true,
        keyHint: '1234',
        headers: [],
        enabled: true,
        models: [{ id: 'm-1', tools: true, vision: false, enabled: true }],
      },
    ],
    defaultProviderId: PROVIDER_ID,
    defaultModelId: 'm-1',
    instructions: '',
    limits: AI_SETTINGS_LIMITS,
  };
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('AiProvidersSection — сохранность правок диалога при ошибке PUT (W2-06-3, #1920)', () => {
  it('при ошибке PUT /settings/ai диалог не размонтируется и сохраняет введённое имя', async () => {
    mutateAsync.mockRejectedValueOnce(new Error('400 Bad Request'));
    render(<AiProvidersSection section="providers" onSection={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter' }));
    const nameInput = screen.getByRole('textbox', {
      name: ui.assistant.settings.name,
    }) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Несохранённое имя' } });

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    // Диалог остался смонтированным и не сбросил правки пользователя на исходное имя.
    const stillMountedInput = screen.getByRole('textbox', {
      name: ui.assistant.settings.name,
    }) as HTMLInputElement;
    expect(stillMountedInput.value).toBe('Несохранённое имя');
  });
});
