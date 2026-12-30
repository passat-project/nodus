import { describe, expect, it } from 'vitest';

import {
  filterCloudLetterRows,
  filterHiddenProjectLetterRows,
  hiddenProjectsExclusionWhere,
  secretProjectsExclusionWhere,
} from './letter-query-where.js';

/** Тесты облачной фильтрации писем и исключения секретных проектов в корреспонденции. */
describe('letter-query-where (cloud privacy)', () => {
  it('filterCloudLetterRows исключает конфиденциальные письма и письма секретных проектов (fail-closed)', async () => {
    const rows = [
      { id: 'open-no-proj', confidential: false, projectId: null },
      { id: 'conf', confidential: true, projectId: null },
      { id: 'open-proj', confidential: false, projectId: 'p-open' },
      { id: 'secret-proj', confidential: false, projectId: 'p-secret' },
    ];
    const filtered = await filterCloudLetterRows(rows, async () => ['p-secret']);
    expect(filtered.map((r) => r.id)).toEqual(['open-no-proj', 'open-proj']);

    // Без порта проектов все привязанные к проектам письма скрываются (fail-closed).
    const failClosed = await filterCloudLetterRows(rows, undefined);
    expect(failClosed.map((r) => r.id)).toEqual(['open-no-proj']);
  });

  it('secretProjectsExclusionWhere строит fail-closed и выборочный фильтр секретных проектов', async () => {
    expect(await secretProjectsExclusionWhere(undefined)).toEqual([{ projectId: null }]);
    expect(await secretProjectsExclusionWhere(async () => [])).toEqual([]);
    expect(await secretProjectsExclusionWhere(async () => ['p-1'])).toEqual([
      { OR: [{ projectId: null }, { projectId: { notIn: ['p-1'] } }] },
    ]);
  });

  it('hiddenProjectsExclusionWhere и filterHiddenProjectLetterRows отсекают скрытые проекты (#2038)', async () => {
    const actor = { id: 'u-1', permissions: [] } as never;
    const emptyScope = async () => ({ hiddenProjectIds: [] as string[] });
    const secretScope = async () => ({ hiddenProjectIds: ['p-secret'] });

    expect(await hiddenProjectsExclusionWhere(actor, emptyScope)).toEqual([]);
    expect(await hiddenProjectsExclusionWhere(actor, secretScope)).toEqual([
      { OR: [{ projectId: null }, { projectId: { notIn: ['p-secret'] } }] },
    ]);

    const rows = [
      { id: 'l-no-proj', projectId: null },
      { id: 'l-open', projectId: 'p-open' },
      { id: 'l-secret', projectId: 'p-secret' },
    ];
    expect((await filterHiddenProjectLetterRows(actor, rows, emptyScope)).map((r) => r.id)).toEqual(
      ['l-no-proj', 'l-open', 'l-secret'],
    );
    expect(
      (await filterHiddenProjectLetterRows(actor, rows, secretScope)).map((r) => r.id),
    ).toEqual(['l-no-proj', 'l-open']);
  });
});
