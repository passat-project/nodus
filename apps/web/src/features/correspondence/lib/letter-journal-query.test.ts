// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { LetterListItem } from '@nodus/contracts';

import {
  buildLetterGroupNames,
  columnIdOfServerField,
  createLetterColumnsBridge,
  extractLetterJournalExtras,
  extractServerLetterFilters,
  letterJournalPresets,
  letterListFieldOfColumn,
  visibleLetterColumnsOf,
} from './letter-journal-query.js';
import { useViewStore } from '../../../shared/views/view-store.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const STAGE_ID = '10000000-0000-4000-8000-000000000001';
const CP_ID = '20000000-0000-4000-8000-000000000001';
const PRJ_ID = '30000000-0000-4000-8000-000000000001';
const PF_ID = '40000000-0000-4000-8000-000000000001';
const TYPE_ID = '50000000-0000-4000-8000-000000000001';

describe('letter-journal-query (#465)', () => {
  it('letterJournalPresets возвращает 6 пресетов для incoming, 3 для outgoing и 1 для new', () => {
    expect(letterJournalPresets('incoming').map((p) => p.id)).toEqual([
      'action_required',
      'unanswered',
      'awaiting_my_close',
      'mine',
      'overdue',
      'confidential',
    ]);
    expect(letterJournalPresets('outgoing').map((p) => p.id)).toEqual([
      'action_required',
      'mine',
      'confidential',
    ]);
    expect(letterJournalPresets('new').map((p) => p.id)).toEqual(['closed_unregistered']);
  });

  it('extractServerLetterFilters переводит серверные поля и поддерживает обратную совместимость', () => {
    const res = extractServerLetterFilters({
      preset: 'unanswered',
      stage: STAGE_ID,
      counterparty: CP_ID,
      project: PRJ_ID,
      portfolio: PF_ID,
      addressee: U1,
      executor: U2,
      regDate: { from: '2026-01-01', to: '2026-12-31' },
      responseDeadline: { from: '2026-06-01' },
      confidential: 'yes',
    });
    expect(res.server).toEqual({
      preset: 'unanswered',
      stageId: STAGE_ID,
      counterpartyId: CP_ID,
      projectId: PRJ_ID,
      portfolioId: PF_ID,
      addresseeId: U1,
      executorId: U2,
      regDateFrom: '2026-01-01',
      regDateTo: '2026-12-31',
      deadlineFrom: '2026-06-01',
      confidential: true,
    });
    expect(res.serverFieldIds.has('stage')).toBe(true);
    expect(res.serverFieldIds.has('confidential')).toBe(true);

    // Старые сохранённые фильтры (mine/overdue и строковое имя контрагента).
    const legacy = extractServerLetterFilters({
      mine: 'yes',
      counterparty: 'ОАО Старое имя',
    });
    expect(legacy.server).toEqual({ preset: 'mine' });
    expect(legacy.serverFieldIds.has('counterparty')).toBe(false);

    // Пресет «Закрытые без регистрации» в фильтре строки поиска вкладки «Новые».
    const closed = extractServerLetterFilters({ preset: 'closed_unregistered' });
    expect(closed.server.preset).toBe('closed_unregistered');
    expect(closed.serverFieldIds.has('preset')).toBe(true);
  });

  it('алиасы колонок и видимые колонки CSV корректно маппятся в серверные поля', () => {
    expect(letterListFieldOfColumn('counterparty')).toBe('correspondent');
    expect(letterListFieldOfColumn('responseDeadline')).toBe('deadline');
    expect(letterListFieldOfColumn('addressee')).toBe('assignee');
    expect(letterListFieldOfColumn('assignmentsCount')).toBe('assignmentsCount');
    expect(letterListFieldOfColumn('spentMinutes')).toBe('spentMinutes');
    expect(letterListFieldOfColumn('unknown_col')).toBeNull();
    expect(columnIdOfServerField('correspondent')).toBe('counterparty');
    expect(columnIdOfServerField('deadline')).toBe('responseDeadline');
    expect(
      visibleLetterColumnsOf([
        { id: 'regNumber' },
        { id: 'counterparty' },
        { id: 'files' },
        { id: 'assignmentsCount' },
      ]),
    ).toEqual([{ field: 'regNumber' }, { field: 'correspondent' }, { field: 'assignmentsCount' }]);
  });

  it('buildLetterGroupNames собирает русские подписи стадий, контрагентов, проектов и типов', () => {
    const row = {
      id: U1,
      stage: { id: STAGE_ID, name: 'На резолюции' },
      counterparty: { id: CP_ID, name: 'ОАО «Заказчик»' },
      project: { id: PRJ_ID, name: 'ЖК Минск' },
      receiptMethod: { id: U2, name: 'Эл. почта' },
      sendMethod: null,
    } as unknown as LetterListItem;
    const names = buildLetterGroupNames([row], [{ id: TYPE_ID, name: 'Входящее' } as never]);
    expect(names.get(STAGE_ID)).toBe('На резолюции');
    expect(names.get(CP_ID)).toBe('ОАО «Заказчик»');
    expect(names.get(PRJ_ID)).toBe('ЖК Минск');
    expect(names.get(U2)).toBe('Эл. почта');
    expect(names.get(TYPE_ID)).toBe('Входящее');
  });

  it('extractLetterJournalExtras извлекает только preset/mine/overdue/portfolio/confidential', () => {
    const res = extractLetterJournalExtras({
      preset: 'action_required',
      portfolio: PF_ID,
      confidential: 'yes',
      stage: STAGE_ID,
      correspondent: CP_ID,
    });
    expect(res.server).toEqual({
      preset: 'action_required',
      portfolioId: PF_ID,
      confidential: true,
    });
    expect([...res.serverFieldIds].sort()).toEqual(['confidential', 'portfolio', 'preset']);
  });

  it('createLetterColumnsBridge переводит алиасы колонок туда и обратно (#1319)', () => {
    const viewKey = 'letters.incoming.test';
    useViewStore.getState().resetView(viewKey);
    const bridge = createLetterColumnsBridge(viewKey, [
      { id: 'regNumber', defaultVisible: true },
      { id: 'counterparty', defaultVisible: true },
      { id: 'addressee', defaultVisible: false },
    ]);
    expect(bridge.snapshotColumns()).toEqual(['regNumber', 'correspondent']);
    bridge.applyColumns(['assignee', 'regNumber']);
    expect(bridge.snapshotColumns()).toEqual(['assignee', 'regNumber']);
  });
});
