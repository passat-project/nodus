// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
import { ErrorCode } from '@nodus/contracts';

// Порядок инициализации демо-данных как в app/mocks-handlers (реестр атрибутов раньше projects).
import '../../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { kbHandlers } from './kb-handlers.js';
import { MOCK_KB_GUIDE_SPACE_ID, resetMockKbStore } from '../../../../shared/mocks/data/kb.js';

/**
 * Parity-тест MSW-хендлеров модуля «База знаний» (#1208):
 * проверяет стартовый сид, цикл переноса (409 KB_PAGE_CYCLE), конфликт версий (409 KB_VERSION_CONFLICT)
 * и запрет черновика папки (422 KB_FOLDER_STATUS_INVALID).
 */
const server = setupServer(...kbHandlers);

describe('MSW-хендлеры модуля kb (паритет с сервером)', () => {
  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(() => {
    server.resetHandlers();
    resetMockKbStore();
  });
  afterAll(() => server.close());

  it('отдаёт стартовую базу «Руководство по Nodus» и её дерево', async () => {
    const spacesRes = await fetch('/api/v1/kb/spaces');
    expect(spacesRes.status).toBe(200);
    const { items } = (await spacesRes.json()) as { items: { id: string; name: string }[] };
    expect(
      items.some((s) => s.id === MOCK_KB_GUIDE_SPACE_ID && s.name === 'Руководство по Nodus'),
    ).toBe(true);

    const treeRes = await fetch(`/api/v1/kb/spaces/${MOCK_KB_GUIDE_SPACE_ID}/tree`);
    expect(treeRes.status).toBe(200);
    const tree = (await treeRes.json()) as { items: unknown[] };
    expect(tree.items.length).toBeGreaterThanOrEqual(4);
  });

  it('ловит цикл переноса (409), конфликт версий (409) и черновик папки (422)', async () => {
    const badFolder = await fetch(`/api/v1/kb/spaces/${MOCK_KB_GUIDE_SPACE_ID}/pages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'folder', title: 'Черновик-папка', status: 'draft' }),
    });
    expect(badFolder.status).toBe(422);
    expect(((await badFolder.json()) as { code: string }).code).toBe(
      ErrorCode.KB_FOLDER_STATUS_INVALID,
    );

    const folderId = '00000000-0000-4000-8000-00000000b101';
    const childPageId = '00000000-0000-4000-8000-00000000b102';
    const cycleRes = await fetch(`/api/v1/kb/pages/${folderId}/move`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parentId: childPageId, position: 0 }),
    });
    expect(cycleRes.status).toBe(409);
    expect(((await cycleRes.json()) as { code: string }).code).toBe(ErrorCode.KB_PAGE_CYCLE);

    const conflictRes = await fetch(`/api/v1/kb/pages/${childPageId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Конфликт', expectedVersion: 99 }),
    });
    expect(conflictRes.status).toBe(409);
    expect(((await conflictRes.json()) as { code: string }).code).toBe(
      ErrorCode.KB_VERSION_CONFLICT,
    );
  });
});
