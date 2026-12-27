// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type KbSpaceDetail } from '@nodus/contracts';

import '../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { resetMockKbStore } from '../../../shared/mocks/data/kb.js';
import { kbKeys } from '../api/kb-keys.js';
import { kbHandlers } from '../api/mocks/kb-handlers.js';
import { KbSpaceDialog } from './kb-space-dialog.js';
import { KbSpaceSwitcher } from './kb-space-switcher.js';

vi.mock('../../../shared/api/roles.js', () => ({ useRoles: () => ({ data: [] }) }));
vi.mock('../../../shared/api/departments-list.js', () => ({ useDepartmentsList: () => [] }));
vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [] } }),
}));

const server = setupServer(...kbHandlers);

function renderQ(node: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

const EXISTING: KbSpaceDetail = {
  id: '00000000-0000-4000-8000-00000000b001',
  kind: 'corporate',
  projectId: null,
  project: null,
  name: 'Руководство',
  slug: 'rukovodstvo',
  description: 'Текст',
  icon: 'book-open',
  tone: 1,
  readMode: 'all',
  editMode: 'restricted',
  projectEditMode: 'participants',
  curator: null,
  createdBy: null,
  pageCount: 2,
  isSystem: false,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  access: { canRead: true, canEdit: true, canManage: true, readOnlyReason: null },
  accessRules: [],
};

/** Тесты `KbSpaceDialog`: защита от `curatorId: null` при создании и inline-подтверждение архивации (#1917). */
describe('KbSpaceDialog — куратор по умолчанию и подтверждение архивации (#1917)', () => {
  beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
  afterEach(() => {
    cleanup();
    server.resetHandlers();
    resetMockKbStore();
  });
  afterAll(() => server.close());

  it('не отправляет curatorId: null при создании корпоративной БЗ без выбранного куратора', async () => {
    const captured: Record<string, unknown>[] = [];
    server.use(
      http.post('/api/v1/kb/spaces', async ({ request }) => {
        captured.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(
          { ...EXISTING, id: '00000000-0000-4000-8000-00000000b998' },
          { status: 201 },
        );
      }),
    );
    const onSaved = vi.fn();
    renderQ(<KbSpaceDialog open space={null} onOpenChange={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByPlaceholderText(ui.kb.fieldNamePlaceholder), {
      target: { value: 'Закрытая БЗ' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(captured).toHaveLength(1);
    expect(captured[0]?.curatorId).toBeUndefined();
  });

  it('требует подтверждение перед архивацией и показывает «Восстановить базу» для архивной БЗ', async () => {
    const onOpenChange = vi.fn();
    renderQ(<KbSpaceDialog open space={EXISTING} onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole('button', { name: ui.kb.archiveSpace }));
    expect(screen.getByText(ui.kb.archiveSpaceConfirmTitle)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();

    // Клик «Отмена» внутри блока подтверждения закрывает только подтверждение, не архивируя базу.
    const cancelButtons = screen.getAllByRole('button', { name: ui.common.cancel });
    fireEvent.click(cancelButtons[0]!);
    expect(screen.queryByText(ui.kb.archiveSpaceConfirmTitle)).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    // Повторный клик + подтверждение выполняют архивацию.
    fireEvent.click(screen.getByRole('button', { name: ui.kb.archiveSpace }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.archiveSpaceConfirmAction }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

    // Для архивной базы доступна «Восстановить базу», кнопка «Сохранить» скрыта, а Enter не шлёт PATCH.
    cleanup();
    onOpenChange.mockReset();
    let patchCalls = 0;
    server.use(
      http.patch(`/api/v1/kb/spaces/${EXISTING.id}`, () => {
        patchCalls += 1;
        return HttpResponse.json({ message: 'archived' }, { status: 409 });
      }),
    );
    renderQ(
      <KbSpaceDialog
        open
        space={{ ...EXISTING, archivedAt: '2026-12-20T00:00:00.000Z' }}
        onOpenChange={onOpenChange}
      />,
    );
    expect(screen.getByRole('button', { name: ui.kb.restoreSpace })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.common.save })).toBeNull();
    const form = screen.getByRole('button', { name: ui.kb.restoreSpace }).closest('form');
    if (form) fireEvent.submit(form);
    expect(patchCalls).toBe(0);
  });

  it('инвалидирует кэш страниц при архивации/восстановлении БЗ и даёт свернуть архивные в переключателе', async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const onOpenChange = vi.fn();
    render(
      <QueryClientProvider client={qc}>
        <KbSpaceDialog
          open
          space={{ ...EXISTING, archivedAt: '2026-12-20T00:00:00.000Z' }}
          onOpenChange={onOpenChange}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.kb.restoreSpace }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: kbKeys.pages() });

    cleanup();
    const archivedSpace = {
      ...EXISTING,
      id: '00000000-0000-4000-8000-00000000b999',
      name: 'Архивный регламент',
      archivedAt: '2026-12-20T00:00:00.000Z',
    };
    const { rerender } = render(
      <KbSpaceSwitcher
        spaces={[EXISTING, archivedSpace]}
        activeSpaceId={archivedSpace.id}
        canCreateSpace={false}
        onSelectSpace={vi.fn()}
        onCreateSpace={vi.fn()}
      />,
    );
    fireEvent.pointerDown(screen.getByRole('button', { name: ui.kb.tabSpaces }), {
      button: 0,
      ctrlKey: false,
    });
    // При открытой архивной БЗ секция раскрыта, но клик по «Скрыть архивные» реально сворачивает её.
    const toggleItem = await screen.findByText(ui.kb.hideArchivedSpaces);
    expect(screen.getByText(ui.kb.spacesArchived)).toBeTruthy();
    fireEvent.click(toggleItem);
    await waitFor(() => {
      expect(screen.queryByText(ui.kb.spacesArchived)).toBeNull();
      expect(screen.getByText(ui.kb.showArchivedSpaces)).toBeTruthy();
    });

    // Переход на обычную активную базу сбрасывает override и держит архивные свёрнутыми.
    rerender(
      <KbSpaceSwitcher
        spaces={[EXISTING, archivedSpace]}
        activeSpaceId={EXISTING.id}
        canCreateSpace={false}
        onSelectSpace={vi.fn()}
        onCreateSpace={vi.fn()}
      />,
    );
    expect(screen.queryByText(ui.kb.spacesArchived)).toBeNull();
  });
});
