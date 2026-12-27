import { describe, expect, it } from 'vitest';
import type { FolderIndicatorDef } from '@nodus/contracts';

import {
  canSubmitIndicator,
  switchIndicatorKind,
  switchIndicatorSource,
} from './node-kind-indicator-draft.js';

const IND_ID = '10000000-0000-4000-8000-000000000001';
const REG_ID = '20000000-0000-4000-8000-000000000001';
const CF_ID = '30000000-0000-4000-8000-000000000001';

const BASE_POINTER: FolderIndicatorDef = {
  id: IND_ID,
  kind: 'pointer',
  name: 'Текущий этап',
  showInTree: true,
  source: {
    kind: 'folder_tasks',
    typeIds: [],
    mode: 'active_or_issued',
    order: 'newest',
    extract: { kind: 'stage' },
  },
  where: [],
};

describe('node-kind-indicator-draft (#865)', () => {
  it('переключает вид показателя между pointer и summary с сохранением имени и showInTree', () => {
    const asSummary = switchIndicatorKind(BASE_POINTER, 'summary');
    expect(asSummary.kind).toBe('summary');
    expect(asSummary.name).toBe('Текущий этап');
    expect(asSummary.showInTree).toBe(true);

    const back = switchIndicatorKind(asSummary, 'pointer');
    expect(back.kind).toBe('pointer');
    expect(back.showInTree).toBe(true);
  });

  it('переключает источник между задачами папки и строками реестра', () => {
    const regPointer = switchIndicatorSource(BASE_POINTER, 'registry_rows', REG_ID, CF_ID);
    expect(regPointer.source).toMatchObject({
      kind: 'registry_rows',
      registryId: REG_ID,
      extract: { kind: 'field', fieldId: CF_ID },
    });

    const summary = switchIndicatorKind(BASE_POINTER, 'summary');
    const regSummary = switchIndicatorSource(summary, 'registry_rows', REG_ID);
    expect(regSummary.source).toEqual({ kind: 'registry_rows', registryId: REG_ID });
    expect(regSummary.kind === 'summary' && regSummary.aggregate.fn).toBe('count');
  });

  it('валидирует полноту черновика перед сохранением', () => {
    expect(canSubmitIndicator(null)).toBe(false);
    expect(canSubmitIndicator(BASE_POINTER)).toBe(true);
    expect(canSubmitIndicator({ ...BASE_POINTER, name: '   ' })).toBe(false);
    expect(canSubmitIndicator(switchIndicatorSource(BASE_POINTER, 'registry_rows', ''))).toBe(
      false,
    );
    expect(
      canSubmitIndicator({
        ...BASE_POINTER,
        source: { ...BASE_POINTER.source, extract: { kind: 'field', fieldId: '' } },
      } as FolderIndicatorDef),
    ).toBe(false);
    expect(
      canSubmitIndicator({
        ...switchIndicatorKind(BASE_POINTER, 'summary'),
        aggregate: { fn: 'sum', field: `cf.${CF_ID}` },
      } as FolderIndicatorDef),
    ).toBe(true);
    expect(
      canSubmitIndicator({
        ...switchIndicatorKind(BASE_POINTER, 'summary'),
        aggregate: { fn: 'sum', field: '' as unknown as `cf.${string}` },
      } as unknown as FolderIndicatorDef),
    ).toBe(false);
    // W1-08-2 (#1920): системные числовые поля задач допустимы для `folder_tasks` и сбрасываются для реестра.
    expect(
      canSubmitIndicator({
        ...switchIndicatorKind(BASE_POINTER, 'summary'),
        aggregate: { fn: 'sum', field: 'plannedMinutes' },
      } as FolderIndicatorDef),
    ).toBe(true);
    expect(
      canSubmitIndicator({
        ...switchIndicatorKind(BASE_POINTER, 'summary'),
        aggregate: { fn: 'max', field: 'spentMinutes' },
      } as FolderIndicatorDef),
    ).toBe(true);
    const switchedToRegistry = switchIndicatorSource(
      {
        ...switchIndicatorKind(BASE_POINTER, 'summary'),
        aggregate: { fn: 'sum', field: 'plannedMinutes' },
      } as FolderIndicatorDef,
      'registry_rows',
      REG_ID,
    );
    expect(canSubmitIndicator(switchedToRegistry)).toBe(false);
  });
});
