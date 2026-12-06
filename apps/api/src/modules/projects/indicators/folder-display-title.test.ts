import { describe, expect, it } from 'vitest';
import type { FolderIndicatorValues } from '@nodus/contracts';

import { renderFolderDisplayTitle } from './folder-display-title.js';
import { evalSystemNumericAggregate } from './folder-indicator-aggregate.js';

const CF_ID = '11111111-1111-4111-8111-111111111111';
const IND_REV = '22222222-2222-4222-8222-222222222222';
const IND_REG = '33333333-3333-4333-8333-333333333333';

describe('renderFolderDisplayTitle (#557)', () => {
  const baseNode = { name: 'ОВ1.1', code: '01-ОВ1.1', customFields: { [CF_ID]: 'ОВ' } };

  it('без шаблона возвращает исходное имя папки', () => {
    expect(renderFolderDisplayTitle(null, baseNode)).toBe('ОВ1.1');
    expect(renderFolderDisplayTitle('   ', baseNode)).toBe('ОВ1.1');
  });

  it('опциональный блок [...] опускается при пустом показателе и раскрывается при заполненном', () => {
    const tpl = `{name}[ · Изм. {ind.${IND_REV}}]`;
    expect(renderFolderDisplayTitle(tpl, baseNode, {})).toBe('ОВ1.1');

    const withRev: FolderIndicatorValues = {
      [IND_REV]: {
        kind: 'pointer_task',
        taskId: '44444444-4444-4444-8444-444444444444',
        taskNumber: 1,
        taskTitle: 'Изм. 2',
        stageId: '77777777-7777-4777-8777-777777777777',
        stageName: 'Выдано в печать',
        stageColor: 'emerald',
        systemState: 'active',
        outcome: null,
        resultIssued: true,
        assigneeId: null,
        deadline: null,
        extraCount: 0,
        v: '2',
      },
    };
    expect(renderFolderDisplayTitle(tpl, baseNode, withRev)).toBe('ОВ1.1 · Изм. 2');
  });

  it('поддерживает {code}, {cf.<id>}, подключи {ind.<id>.stageName} и pointer_registry', () => {
    const values: FolderIndicatorValues = {
      [IND_REV]: {
        kind: 'pointer_task',
        taskId: '44444444-4444-4444-8444-444444444444',
        taskNumber: 2,
        taskTitle: 'Разработка',
        stageId: '77777777-7777-4777-8777-777777777777',
        stageName: 'В работе',
        stageColor: 'blue',
        systemState: 'active',
        outcome: null,
        resultIssued: false,
        assigneeId: null,
        deadline: null,
        extraCount: 0,
        v: '2',
      },
      [IND_REG]: {
        kind: 'pointer_registry',
        rowId: '55555555-5555-4555-8555-555555555555',
        registryId: '66666666-6666-4666-8666-666666666666',
        rowNumber: '1234-1',
        v: '1234-1',
      },
    };
    const tpl = `{code} ({cf.${CF_ID}}) — {ind.${IND_REV}.stageName} [{ind.${IND_REG}.rowNumber}]`;
    expect(renderFolderDisplayTitle(tpl, baseNode, values)).toBe('01-ОВ1.1 (ОВ) — В работе 1234-1');
  });
});

describe('evalSystemNumericAggregate (#557)', () => {
  it('считает сумму, минимум и максимум по spentMinutes и plannedMinutes', () => {
    const tasks = [
      { spentMinutes: 90, plannedMinutes: 120 },
      { spentMinutes: 30, plannedMinutes: null },
      { spentMinutes: 60, plannedMinutes: 60 },
    ];
    expect(evalSystemNumericAggregate('sum', 'spentMinutes', tasks)).toEqual({
      kind: 'summary_number',
      v: 180,
      total: 3,
    });
    expect(evalSystemNumericAggregate('min', 'spentMinutes', tasks)).toEqual({
      kind: 'summary_number',
      v: 30,
      total: 3,
    });
    expect(evalSystemNumericAggregate('max', 'plannedMinutes', tasks)).toEqual({
      kind: 'summary_number',
      v: 120,
      total: 2,
    });
    expect(evalSystemNumericAggregate('sum', 'spentMinutes', [])).toEqual({
      kind: 'summary_number',
      v: 0,
      total: 0,
    });
  });
});
