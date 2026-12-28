import { describe, expect, it, vi } from 'vitest';
import { CSV_EXPORT, Permission, type AuthUser, type CreateListExportBody } from '@nodus/contracts';

import {
  buildExportCsvBuffer,
  buildQueuedExportQuery,
  exportFileName,
  isExportEntityEnabled,
  resolveExportActorTokens,
} from './list-export.helper.js';
import type {
  ListExportQuery,
  ListExportRow,
  ListExportSource,
} from './list-export-source.port.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const CF_1 = '00000000-0000-4000-8000-000000000040';
const CF_DEL = '00000000-0000-4000-8000-000000000041';
const IND_1 = '00000000-0000-4000-8000-000000000050';

const user: AuthUser = {
  id: U1,
  email: 'u1@test.local',
  displayName: 'Иванов',
  permissions: [Permission.TASK_VIEW_ALL],
};

/** Unit-тесты хелперов CSV-выгрузки `list-export.helper.ts` (#1319). */
describe('list-export.helper (#1319)', () => {
  it('exportFileName, isExportEntityEnabled и resolveExportActorTokens покрывают все ветки', async () => {
    expect(exportFileName('task')).toMatch(/^Выгрузка \(Задачи\) \d{4}-\d{2}-\d{2}\.csv$/);
    expect(exportFileName('custom_unknown')).toMatch(/^Выгрузка \(custom_unknown\)/);

    const flags = { isEnabled: vi.fn(async (mod: string) => mod !== 'registries') };
    expect(await isExportEntityEnabled(undefined, 'task')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'project')).toBe(false);
    expect(await isExportEntityEnabled(flags as never, 'task')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'letter')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'folder')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'registry_row')).toBe(false);

    const resolver = {
      resolveTokens: vi.fn(async () => ({ userIdsByToken: new Map(), deptIdsByToken: new Map() })),
    };
    expect(await resolveExportActorTokens(user, [], resolver as never)).toBeUndefined();
    await resolveExportActorTokens(
      user,
      [
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: { kind: 'me' } }],
        },
      ],
      resolver as never,
    );
    expect(resolver.resolveTokens).toHaveBeenCalledTimes(1);
  });

  it('buildExportCsvBuffer собирает заголовки, дедуплицирует колонки и пишет батчами по 500 строк', async () => {
    const columns: CreateListExportBody['columns'] = [
      { field: 'title' },
      { field: 'title' },
      { field: `cf.${CF_1}` },
      { field: `cf.${CF_DEL}` },
      { field: `ind.${IND_1}` },
    ];
    const source: ListExportSource = {
      supports: () => true,
      count: async () => 502,
      columnLabels: async () => new Map([[`ind.${IND_1}`, 'Сумма по папке']]),
      async *rows(): AsyncGenerator<ListExportRow> {
        for (let i = 0; i < 502; i++) {
          yield {
            id: `r-${i}`,
            values: {
              title: `Задача ${i}`,
              [`cf.${CF_1}`]: i,
              [`cf.${CF_DEL}`]: null,
              [`ind.${IND_1}`]: 10,
            },
          };
        }
      },
    };
    const customFields = { definitions: vi.fn(async () => [{ id: CF_1, name: 'Шифр' }]) };
    const query = {
      entity: 'task',
      scope: { kind: 'journal' },
      filter: [],
      sort: [],
    } as ListExportQuery;

    const { buffer, rowCount } = await buildExportCsvBuffer(
      user,
      query,
      columns,
      source,
      customFields as never,
    );
    const text = buffer.toString('utf8');
    expect(rowCount).toBe(502);
    expect(text.startsWith(CSV_EXPORT.bom)).toBe(true);
    expect(text).toContain('Шифр');
    expect(text).toContain('Сумма по папке');
  });

  it('buildQueuedExportQuery восстанавливает search из scopeJson.__search и очищает служебное поле (#1970)', () => {
    const query = buildQueuedExportQuery(
      'task',
      {
        scopeJson: { kind: 'journal', viewKey: 'tasks.list', __search: 'Смета' },
        filterJson: [],
        filterTreeJson: null,
        sortJson: [],
      },
      undefined,
    );
    expect(query.search).toBe('Смета');
    expect(query.scope).toEqual({ kind: 'journal', viewKey: 'tasks.list' });
  });
});
