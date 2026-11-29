// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType, TaskTemplate, UpdateTaskTemplateBody } from '@nodus/contracts';
import { normalizeTypeConfig, ui } from '@nodus/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

// Право настройки процессов — серверная истина, хук прячет редактор: разделу
// шаблонов важно только, что без права он объясняет причину и не запрашивает.
vi.mock('../../../../shared/api/use-can-manage-workflows.js', () => ({
  useCanManageWorkflows: vi.fn(),
}));

import { useCanManageWorkflows } from '../../../../shared/api/use-can-manage-workflows.js';
import { processTypeIds } from '../../../../shared/mocks/data/process-type-ids.js';
import { ProcessTypeTemplatesSection } from './process-type-templates-section.js';

/**
 * Раздел «Шаблоны» настройки типа задачи (#436): список шаблонов из MSW,
 * правило исполнителя (по умолчанию — по каждому отмеченному подразделению)
 * с заменой в окне, удаление — архив с возвратом (на шаблон ссылаются
 * кнопки, поэтому не удаление навсегда).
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
/** Тела PATCH: проверяем, что редактор пишет ровно правило исполнителя. */
let patches: UpdateTaskTemplateBody[] = [];
/** Запросы списка шаблонов: без права их быть не должно. */
const listRequests = vi.fn();

const archive = (id: string, archived: boolean) => {
  const found = templates.find((entry) => entry.id === id);
  if (!found) return HttpResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  found.archivedAt = archived ? '2026-11-02T00:00:00.000Z' : null;
  return HttpResponse.json(found);
};

const server = setupServer(
  http.get('/api/v1/custom-fields/definitions', () => HttpResponse.json([])),
  http.get('/api/v1/workflows/types/:typeId/templates', () => {
    listRequests();
    return HttpResponse.json(templates);
  }),
  http.patch('/api/v1/workflows/templates/:id', async ({ request, params }) => {
    const body = (await request.json()) as UpdateTaskTemplateBody;
    patches.push(body);
    const found = templates.find((entry) => entry.id === params.id);
    if (!found) return HttpResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
    Object.assign(found, body);
    return HttpResponse.json(found);
  }),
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
const choose = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(() => {
  vi.mocked(useCanManageWorkflows).mockReturnValue(true);
  templates = [template()];
  patches = [];
  listRequests.mockClear();
});
afterEach(() => {
  server.resetHandlers();
  cleanup();
  vi.clearAllMocks();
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

  it('исполнитель: «руководитель отмеченного подразделения» — с заменой в окне', async () => {
    renderSection();
    await waitFor(() => expect(list().getByText('Поручение')).toBeTruthy());

    choose(t.assignee, t.assigneeKinds.picked_head);
    // Правило сохранено сразу; замена в окне по умолчанию разрешена.
    await waitFor(() =>
      expect(patches).toContainEqual({ assignee: { kind: 'picked_head', editable: true } }),
    );
    await waitFor(() => expect(screen.getByText(t.assigneeKindHints.picked_head)).toBeTruthy());
  });

  it('«Можно заменить в окне»: переключатель снимает замену у правила', async () => {
    templates = [template({ assignee: { kind: 'picked_head', editable: true } })];
    renderSection();
    await waitFor(() => expect(list().getByText('Поручение')).toBeTruthy());

    const editable = screen.getByRole('switch', { name: new RegExp(t.editable) });
    expect(editable.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(editable);
    await waitFor(() =>
      expect(patches).toContainEqual({ assignee: { kind: 'picked_head', editable: false } }),
    );
  });

  it('без права настройки процессов — объяснение вместо редактора и без запросов', () => {
    vi.mocked(useCanManageWorkflows).mockReturnValue(false);
    renderSection();

    expect(screen.getByText(t.noRights)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: t.section })).toBeNull();
    expect(listRequests).not.toHaveBeenCalled();
  });
});
