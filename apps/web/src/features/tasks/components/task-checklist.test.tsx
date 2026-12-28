// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskDetail } from '@nodus/contracts';

import { TaskChecklist } from './task-checklist.js';

const TASK = {
  id: '30000000-0000-4000-8000-000000000002',
  checklistTotal: 2,
  checklistDone: 0,
  checklist: [
    { id: '50000000-0000-4000-8000-000000000001', text: 'Подтверждённый', done: false },
    { id: 'temp-1', text: 'Летящий', done: false },
  ],
  access: { canEdit: true, canEditChecklist: true, canCheck: true },
} as unknown as TaskDetail;

describe('TaskChecklist: темп-пункт до подтверждения', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('чекбокс темпа заблокирован — PATCH на temp-id не уходит (иначе 404)', () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <TaskChecklist task={TASK} />
      </QueryClientProvider>,
    );

    const temp = screen.getByRole('checkbox', { name: 'Летящий' });
    expect(temp).toHaveProperty('disabled', true);
    fireEvent.click(temp);
    expect(fetchMock).not.toHaveBeenCalled();

    expect(screen.getByRole('checkbox', { name: 'Подтверждённый' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  it('длинный неразрывный пункт чек-листа имеет wrap-anywhere и не вытесняет кнопку удаления (#1968)', () => {
    const longText = 'https://example.com/' + 'a'.repeat(160);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <TaskChecklist
          task={{
            ...TASK,
            checklistTotal: 1,
            checklist: [
              { id: '50000000-0000-4000-8000-000000000009', text: longText, done: false },
            ],
          }}
        />
      </QueryClientProvider>,
    );

    const textNode = screen.getByText(longText);
    expect(textNode.className).toContain('wrap-anywhere');
    expect(textNode.className).toContain('min-w-0');
    const deleteBtn = screen.getByRole('button', { name: 'Удалить пункт' });
    expect(deleteBtn.className).toContain('shrink-0');
  });

  it('кнопка добавления пункта зависит от canEditChecklist, а не от canEdit (#1961)', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <TaskChecklist
          task={{ ...TASK, access: { ...TASK.access, canEdit: false, canEditChecklist: true } }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: /Добавить пункт/i })).toBeTruthy();

    rerender(
      <QueryClientProvider client={qc}>
        <TaskChecklist
          task={{ ...TASK, access: { ...TASK.access, canEdit: true, canEditChecklist: false } }}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: /Добавить пункт/i })).toBeNull();
  });
});
