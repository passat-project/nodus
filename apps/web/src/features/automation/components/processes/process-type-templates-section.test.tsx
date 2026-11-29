// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProcessType, TaskTemplate } from '@nodus/contracts';
import { normalizeTypeConfig, ui } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { processTypeIds } from '../../../../shared/mocks/data/process-type-ids.js';
import { ProcessTypeTemplatesSection } from './process-type-templates-section.js';

/**
 * Раздел «Шаблоны» настройки типа задачи (#436): список шаблонов из MSW,
 * удаление — архив с возвратом (на шаблон ссылаются кнопки, поэтому не
 * удаление навсегда).
 */

const t = ui.automation.templates;

const TYPE = {
  id: processTypeIds.standard,
  code: 'task',
  name: 'Стандартный',
  category: 'task',
  direction: null,
  icon: 'square-check',
  color: 'neutral',
  description: '',
  creatable: true,
  isSystem: true,
  sortOrder: 0,
  archivedAt: null,
  workflowId: '20000000-0000-4000-8000-000000000950',
  config: normalizeTypeConfig({
    creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: true },
  }),
  viewer: { canView: true, canCreate: true },
  numbering: null,
} as unknown as ProcessType;

const template = (patch: Partial<TaskTemplate> = {}): TaskTemplate => ({
  id: '30000000-0000-4000-8000-000000000901',
  typeId: TYPE.id,
  name: 'Поручение',
  title: { kind: 'literal', value: 'Поручение' } as unknown as TaskTemplate['title'],
  fields: [],
  assignee: null,
  deadline: null,
  sortOrder: 0,
  archivedAt: null,
  ...patch,
});

/** Шаблоны типа — состояние мока; атрибуты типа пусты (карточке хватает). */
let templates: TaskTemplate[] = [];

const archive = (id: string, archived: boolean) => {
  const found = templates.find((entry) => entry.id === id);
  if (!found) return HttpResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  found.archivedAt = archived ? '2026-11-02T00:00:00.000Z' : null;
  return HttpResponse.json(found);
};

const server = setupServer(
  http.get('/api/v1/custom-fields/definitions', () => HttpResponse.json([])),
  http.get('/api/v1/workflows/types/:typeId/templates', () => HttpResponse.json(templates)),
  http.post('/api/v1/workflows/templates/:id/archive', ({ params }) =>
    archive(String(params.id), true),
  ),
  http.post('/api/v1/workflows/templates/:id/restore', ({ params }) =>
    archive(String(params.id), false),
  ),
);

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<ProcessTypeTemplatesSection type={TYPE} />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const list = () => within(screen.getByRole('navigation', { name: t.section }));
const nameInput = () => screen.getByRole('textbox') as HTMLInputElement;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(() => {
  templates = [template()];
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

describe('раздел «Шаблоны» типа задачи (#436)', () => {
  it('список шаблонов из MSW: живые строки, архивная — с пометкой; «Добавить шаблон» на месте', async () => {
    templates = [
      template(),
      template({
        id: '30000000-0000-4000-8000-000000000902',
        name: 'Смета',
        sortOrder: 1,
        archivedAt: '2026-11-01T00:00:00.000Z',
      }),
    ];
    renderSection();

    await waitFor(() => expect(list().getByText('Поручение')).toBeTruthy());
    expect(list().getByText('Смета')).toBeTruthy();
    // Архивная строка помечена: на шаблон ссылаются кнопки, он не удалён.
    expect(list().getByText(t.archived)).toBeTruthy();
    // Выбран первый шаблон — справа его карточка.
    expect(screen.getByRole('region', { name: 'Поручение' })).toBeTruthy();
    expect(screen.getByRole('button', { name: t.add })).toBeTruthy();
  });

  it('архив и возврат: пометка в списке, карточка только для чтения и снова правится', async () => {
    renderSection();
    await waitFor(() => expect(list().getByText('Поручение')).toBeTruthy());
    expect(nameInput().disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: t.archive }));
    await waitFor(() => expect(screen.getByText(t.archived)).toBeTruthy());
    expect(nameInput().disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: t.restore }));
    await waitFor(() => expect(screen.queryByText(t.archived)).toBeNull());
    expect(nameInput().disabled).toBe(false);
  });
});
