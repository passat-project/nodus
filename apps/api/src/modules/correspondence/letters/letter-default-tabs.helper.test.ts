import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { resolveLetterDefaultTabs } from './letter-default-tabs.helper.js';

const USER: AuthUser = { id: 'u1', email: 'u1@nodus.by', displayName: 'User', permissions: [] };
const REG_OK = '00000000-0000-4000-8000-000000000010';
const REG_NO = '00000000-0000-4000-8000-000000000011';
const VIEW_OK = '00000000-0000-4000-8000-000000000020';

describe('resolveLetterDefaultTabs (#637)', () => {
  it('фильтрует закреплённые вкладки письма по правам источников и наличию проекта', async () => {
    const catalog = {
      typeById: vi.fn(async () => ({
        config: {
          defaultTabs: [
            {
              id: 'r-ok',
              title: 'Реестр письма',
              source: { kind: 'registry', registryId: REG_OK, scope: 'record' },
            },
            {
              id: 'r-no',
              title: 'Скрытый',
              source: { kind: 'registry', registryId: REG_NO, scope: 'record' },
            },
            {
              id: 'v-prj',
              title: 'Список проекта',
              source: { kind: 'saved_view', viewId: VIEW_OK, scope: 'project' },
            },
            { id: 'rel', title: 'Связанные', source: { kind: 'related_records' } },
          ],
        },
      })),
    };
    const deps = {
      catalog: catalog as never,
      registries: { canViewRegistry: vi.fn(async (id: string) => id === REG_OK) } as never,
      savedViews: { canView: vi.fn(async () => true) } as never,
    };

    const withProject = await resolveLetterDefaultTabs(
      { typeId: 'lt-1', projectId: 'prj-1' },
      USER,
      deps,
    );
    expect(withProject.map((t) => t.id)).toEqual(['r-ok', 'v-prj', 'rel']);

    const withoutProject = await resolveLetterDefaultTabs(
      { typeId: 'lt-1', projectId: null },
      USER,
      deps,
    );
    expect(withoutProject.map((t) => t.id)).toEqual(['r-ok', 'rel']);
  });
});
