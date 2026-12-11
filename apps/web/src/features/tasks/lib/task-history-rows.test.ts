import { describe, expect, it } from 'vitest';
import { TASK_EVENTS, ui, type TaskHistoryItem } from '@nodus/contracts';

import { actionHistoryRows } from './task-history-rows.js';

const item = (overrides: Partial<TaskHistoryItem> = {}): TaskHistoryItem =>
  ({
    id: 'e1',
    type: TASK_EVENTS.ACTION_PRESSED,
    actor: { id: 'u1', displayName: 'Администратор' },
    payload: { actionName: 'Добавить замечание', stageName: 'В работе' },
    createdAt: '2026-11-16T10:00:00.000Z',
    ...overrides,
  }) as TaskHistoryItem;

const ID = '00000000-0000-4000-8000-000000000001';
const VIA_STEP = {
  kind: 'step',
  buttonKind: 'transition',
  buttonId: ID,
  buttonName: 'Завершить',
  sourceKind: 'task',
  sourceId: ID,
  actorId: ID,
  cascade: false,
} as const;
const VIA_RULE = {
  kind: 'rule',
  ruleId: ID,
  ruleName: 'Автоперевод',
  sourceKind: 'task',
  sourceId: ID,
  cascade: false,
} as const;
const history = ui.automation.steps.history;

describe('actionHistoryRows — нажатия действий в «Истории» (#633, аудит Б3)', () => {
  it('нажатие действия — строка «Действие: X · в статусе Y» с автором и временем', () => {
    expect(actionHistoryRows([item()])).toEqual([
      {
        id: 'e1',
        text: `${ui.tasks.historyAction}: Добавить замечание · ${ui.tasks.historyInStage} В работе`,
        at: '2026-11-16T10:00:00.000Z',
        actor: 'Администратор',
      },
    ]);
  });

  it('прочие события журнала в «Историю» действий не попадают', () => {
    expect(
      actionHistoryRows([item({ type: TASK_EVENTS.UPDATED }), item({ id: 'e2' })]).map(
        (row) => row.id,
      ),
    ).toEqual(['e2']);
  });

  it('нажатие без автора (системное) не ломает строку', () => {
    const [row] = actionHistoryRows([item({ actor: null })]);
    expect(row?.actor).toBe('');
    expect(row?.text).toContain('Добавить замечание');
  });

  it('изменение шагом кнопки — строка с кнопкой, что изменилось и кто нажал (#634)', () => {
    const [row] = actionHistoryRows([
      item({ id: 'v1', type: TASK_EVENTS.UPDATED, payload: { via: VIA_STEP } }),
    ]);
    expect(row).toEqual({
      id: 'v1',
      text: `${history.viaStep} «Завершить» · ${history.events.updated} · ${history.pressed} Администратор`,
      at: '2026-11-16T10:00:00.000Z',
      actor: 'Администратор',
    });
  });

  it('изменение правилом — строка с правилом и без «нажал»; смена статуса — с именем', () => {
    const [row] = actionHistoryRows([
      item({
        type: TASK_EVENTS.STAGE_CHANGED,
        payload: { via: VIA_RULE, toStageName: 'Готово' },
      }),
    ]);
    expect(row?.text).toBe(
      `${history.viaRule} «Автоперевод» · ${history.events.stageChanged}: Готово`,
    );
    expect(row?.text).not.toContain(history.pressed);
  });

  it('правило с хозяином-папкой принимается: подписи источника нет, строка та же (#448)', () => {
    const [row] = actionHistoryRows([
      item({
        type: TASK_EVENTS.UPDATED,
        payload: { via: { ...VIA_RULE, sourceKind: 'node' } },
      }),
    ]);
    expect(row?.text).toBe(`${history.viaRule} «Автоперевод» · ${history.events.updated}`);
  });

  it('шаг без известного автора — без хвоста «нажал»', () => {
    const [row] = actionHistoryRows([
      item({ type: TASK_EVENTS.ASSIGNED, actor: null, payload: { via: VIA_STEP } }),
    ]);
    expect(row?.text).toBe(`${history.viaStep} «Завершить» · ${history.events.assigned}`);
    expect(row?.actor).toBe('');
  });

  it('via у прочих событий журнала строку не создаёт', () => {
    expect(
      actionHistoryRows([
        item({ id: 'x1', type: TASK_EVENTS.TIME_LOGGED, payload: { via: VIA_STEP } }),
        item({ id: 'x2', type: TASK_EVENTS.UPDATED, payload: { via: { kind: 'broken' } } }),
      ]),
    ).toEqual([]);
  });

  it('правка закреплённого поля с lockReason попадает в «Историю» задачи (#1416)', () => {
    const [row] = actionHistoryRows([
      item({
        id: 'l1',
        type: TASK_EVENTS.UPDATED,
        payload: { fields: ['deadline'], lockReason: 'Перенос по письму заказчика' },
      }),
    ]);
    expect(row).toEqual({
      id: 'l1',
      text: `${ui.tasks.historyLockedChange}: Перенос по письму заказчика`,
      at: '2026-11-16T10:00:00.000Z',
      actor: 'Администратор',
    });
  });
});
