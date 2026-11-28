import { describe, expect, it } from 'vitest';

import { startColumnsOf } from './view-tab-columns.js';

const fields = [{ id: 'title' }, { id: 'stage' }, { id: 'assignee' }];

describe('колонки вкладки-списка (#1076)', () => {
  it('новый список без колонок — колонки по умолчанию, не пустая таблица', () => {
    expect(startColumnsOf([], fields)).toBeNull();
    expect(startColumnsOf([{ field: 'gone' }], fields)).toBeNull();
  });

  it('колонки вида — первыми и видимыми, остальные — скрытыми', () => {
    expect(startColumnsOf([{ field: 'stage' }, { field: 'title' }], fields)).toEqual([
      { id: 'stage', visible: true },
      { id: 'title', visible: true },
      { id: 'assignee', visible: false },
    ]);
  });
});
