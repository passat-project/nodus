// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';

import { useUiPrefsStore } from '../../../shared/preferences/ui-prefs-store.js';
import { useLetterCardTabs } from './use-letter-card-tabs.js';

vi.mock('../../../shared/registries/api/registries-api.js', () => ({
  useRegistries: () => ({ data: [], isSuccess: false }),
}));
vi.mock('../../../shared/views/list-ext/saved-views-api.js', () => ({
  useCatalogSavedViews: () => ({ data: [], isSuccess: false }),
}));

const LETTER = {
  id: 'l-1',
  project: { id: 'p-1', name: 'Проект' },
  body: { kind: 'pdf', attachmentId: 'att-body' },
  access: { isParticipant: true },
  attachments: [
    { id: 'att-body', name: 'body.pdf', mime: 'application/pdf' },
    { id: 'att-extra', name: 'extra.pdf', mime: 'application/pdf' },
  ],
  defaultTabs: [{ id: 'rel-1', title: 'Связанные', source: { kind: 'related_records' as const } }],
} as unknown as LetterDetail;

function Probe({
  letterId = LETTER.id,
  letter = LETTER,
}: {
  letterId?: string;
  letter?: LetterDetail | null;
}) {
  const res = useLetterCardTabs(letterId, letter ?? undefined);
  return (
    <div>
      <span data-testid="tabs">{res.cardTabs.visibleTabs.join(',')}</span>
      <span data-testid="active">{res.cardTabs.state.groups[0]?.active ?? ''}</span>
      <span data-testid="host-active">{res.prunedTabs?.active ?? ''}</span>
      <span data-testid="file">{res.activeFileId ?? ''}</span>
      <button type="button" onClick={() => res.openAttachment('att-extra')}>
        open-extra
      </button>
      <button type="button" onClick={() => res.openAttachment('att-body')}>
        open-body
      </button>
      <button type="button" onClick={() => res.activateChat()}>
        open-chat
      </button>
      <button type="button" onClick={() => res.onCloseFile('att-extra')}>
        close-extra
      </button>
      <button type="button" onClick={() => res.onActivateTab('history')}>
        activate-history
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  useUiPrefsStore.setState({ personal: {}, company: {} });
});

describe('useLetterCardTabs (#637)', () => {
  it('собирает системные + закреплённые вкладки, открывает/закрывает вложения и активирует чат', () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('tabs').textContent).toContain('body,chat,history,pinned:rel-1');
    expect(screen.getByTestId('file').textContent).toBe('att-body');

    act(() => screen.getByRole('button', { name: 'open-extra' }).click());
    expect(screen.getByTestId('tabs').textContent).toContain('file:att-extra');
    expect(screen.getByTestId('file').textContent).toBe('att-extra');

    act(() => screen.getByRole('button', { name: 'open-body' }).click());
    expect(screen.getByTestId('active').textContent).toBe('body');

    act(() => screen.getByRole('button', { name: 'open-chat' }).click());
    expect(screen.getByTestId('active').textContent).toBe('chat');

    act(() => screen.getByRole('button', { name: 'activate-history' }).click());
    act(() => screen.getByRole('button', { name: 'close-extra' }).click());
    expect(screen.getByTestId('tabs').textContent).not.toContain('file:att-extra');
  });

  it('синхронно сбрасывает вкладки при смене письма (#1887)', () => {
    const client = new QueryClient();
    const second = {
      ...LETTER,
      id: 'l-2',
      attachments: [{ id: 'att-other', name: 'other.pdf', mime: 'application/pdf' }],
      body: { kind: 'none' },
      defaultTabs: [],
    } as unknown as LetterDetail;
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    act(() => screen.getByRole('button', { name: 'open-extra' }).click());
    expect(screen.getByTestId('tabs').textContent).toContain('file:att-extra');
    expect(screen.getByTestId('file').textContent).toBe('att-extra');

    rerender(
      <QueryClientProvider client={client}>
        <Probe letterId="l-2" letter={second} />
      </QueryClientProvider>,
    );
    // Новое письмо без документа стартует на дефолтной вкладке «Чат», а не
    // на вкладке/активной из прошлого письма (#1887, замечание валидатора).
    expect(screen.getByTestId('tabs').textContent).not.toContain('att-extra');
    expect(screen.getByTestId('tabs').textContent).not.toContain('file:');
    expect(screen.getByTestId('active').textContent).toBe('chat');
    expect(screen.getByTestId('host-active').textContent).toBe('chat');
    expect(screen.getByTestId('file').textContent).not.toBe('att-extra');
  });

  it('не наследует вкладку прошлого письма, пока новое грузится, и открывает его дефолтную (#1887)', () => {
    const client = new QueryClient();
    const second = {
      ...LETTER,
      id: 'l-3',
      attachments: [],
      body: { kind: 'none' },
      defaultTabs: [],
    } as unknown as LetterDetail;
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    act(() => screen.getByRole('button', { name: 'open-extra' }).click());
    expect(screen.getByTestId('active').textContent).toBe('file:att-extra');

    // Переход на письмо, данных которого ещё нет (скелетон): хост не должен
    // унаследовать файловую/активную вкладку прошлого письма.
    rerender(
      <QueryClientProvider client={client}>
        <Probe letterId="l-3" letter={null} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('host-active').textContent).not.toContain('file:att-extra');

    rerender(
      <QueryClientProvider client={client}>
        <Probe letterId="l-3" letter={second} />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('active').textContent).toBe('chat');
    expect(screen.getByTestId('host-active').textContent).toBe('chat');
  });
});
