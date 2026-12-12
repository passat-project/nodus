import { describe, expect, it } from 'vitest';
import type { ProjectDetail, WorkflowRule, WorkflowTransition } from '@nodus/contracts';

import { autoRuleNamesForTransition, buildLocalRouteGeometry } from './project-route-geometry.js';

const CURRENT: ProjectDetail['stage'] = {
  id: 'st-2',
  name: 'Проверка',
  order: 2,
  systemState: 'active',
  color: 'warning',
  outcome: null,
};

/** Фабрика перехода для тестов локальной центрированной схемы. */
function makeTransition(
  id: string,
  toStageId: string,
  toStageName: string,
  toStageOrder: number,
  blocked = false,
): WorkflowTransition {
  return {
    id,
    name: `Кнопка ${id}`,
    toStageId,
    toStageName,
    toStageState: 'active',
    toStageColor: 'info',
    toStageOutcome: null,
    toStageOrder,
    display: 'button',
    intent: 'action',
    form: null,
    blockedBy: blocked ? [{ kind: 'formula', title: 'Не выполнены условия комплектов' }] : [],
    validators: [],
    canOverride: false,
  };
}

describe('project-route-geometry — локальная центрированная схема (#856)', () => {
  it('раскладывает возврат слева, текущий этап в центре и веер следующих этапов справа', () => {
    const geo = buildLocalRouteGeometry(CURRENT, [
      makeTransition('t-back', 'st-1', 'Подготовка', 1),
      makeTransition('t-fwd-1', 'st-3', 'Завершён', 3, true),
      makeTransition('t-fwd-2', 'st-4', 'Приостановлен', 4),
    ]);

    expect(geo.nodes).toHaveLength(4);
    expect(geo.edges).toHaveLength(3);
    // Ширина 3 колонок всегда укладывается в окно 940px без горизонтального скролла.
    expect(geo.width).toBeLessThanOrEqual(900);

    const currentNode = geo.nodes.find((n) => n.role === 'current')!;
    const backNode = geo.nodes.find((n) => n.id === 'st-1')!;
    const fwd1 = geo.nodes.find((n) => n.id === 'st-3')!;
    const fwd2 = geo.nodes.find((n) => n.id === 'st-4')!;

    expect(backNode.x).toBeLessThan(currentNode.x);
    expect(fwd1.x).toBeGreaterThan(currentNode.x);
    expect(fwd2.x).toBe(fwd1.x);

    // Импульс возврата идёт справа налево (от центра к левому узлу).
    const backEdge = geo.edges.find((e) => e.toId === 'st-1')!;
    expect(backEdge.side).toBe('left');
    expect(backEdge.start.x).toBeGreaterThan(backEdge.end.x);

    // Импульс вперёд идёт слева направо (от центра к правому узлу).
    const fwdEdge = geo.edges.find((e) => e.toId === 'st-3')!;
    expect(fwdEdge.side).toBe('right');
    expect(fwdEdge.start.x).toBeLessThan(fwdEdge.end.x);
    expect(fwdEdge.allBlocked).toBe(true);
  });

  it('дедуплицирует параллельные кнопки в один целевой этап и компактно центрирует 2 колонки', () => {
    const geo = buildLocalRouteGeometry(CURRENT, [
      makeTransition('t1', 'st-3', 'Завершён', 3, true),
      makeTransition('t2', 'st-3', 'Завершён', 3, false),
    ]);

    expect(geo.nodes).toHaveLength(2);
    expect(geo.edges).toHaveLength(1);
    expect(geo.edges[0]?.transitionIds).toEqual(['t1', 't2']);
    expect(geo.edges[0]?.allBlocked).toBe(false);
    expect(geo.width).toBeLessThan(500);
  });

  it('расширяет колонку под длинные названия и переводит сверхдлинные в 2 строки без обрезки', () => {
    const geo = buildLocalRouteGeometry(CURRENT, [
      makeTransition('t1', 'st-3', 'Согласование заказчика', 3),
      makeTransition('t2', 'st-4', 'Очень длинное название этапа из сорока символов', 4),
    ]);

    const medium = geo.nodes.find((n) => n.id === 'st-3')!;
    const veryLong = geo.nodes.find((n) => n.id === 'st-4')!;
    expect(medium.w).toBeGreaterThan(200);
    expect(medium.h).toBe(40);
    expect(veryLong.w).toBe(250);
    expect(veryLong.h).toBe(56);
  });

  it('не считает узел заблокированным на графе, если не хватает только заполняемых в окне полей (#1453)', () => {
    const fieldsOnly: WorkflowTransition = {
      ...makeTransition('t-fields', 'st-3', 'Завершён', 3, false),
      blockedBy: [{ kind: 'fields_required', fields: ['endDate'] }],
    };
    const geoEditable = buildLocalRouteGeometry(CURRENT, [fieldsOnly]);
    expect(geoEditable.edges[0]?.allBlocked).toBe(false);
    expect(geoEditable.nodes.find((n) => n.id === 'st-3')?.allBlocked).toBe(false);

    // В архиве (`canEdit: false`) поля уже нельзя дозаполнить — блокер становится внешним.
    const geoReadOnly = buildLocalRouteGeometry(CURRENT, [fieldsOnly], {
      canEdit: false,
      canLogTime: false,
      canCheck: false,
    });
    expect(geoReadOnly.edges[0]?.allBlocked).toBe(true);
  });

  it('возвращает названия только включённых автоправил для данного перехода', () => {
    const rules: WorkflowRule[] = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        name: 'Автоперевод',
        enabled: true,
        ownerId: null,
        event: { kind: 'created_closed' },
        conditions: [],
        onAutomation: false,
        steps: [
          {
            kind: 'transition',
            condition: null,
            target: { subject: { kind: 'self' }, where: [] },
            to: {
              kind: 'button',
              typeId: '20000000-0000-4000-8000-000000000001',
              transitionId: '30000000-0000-4000-8000-000000000001',
            },
            writes: [],
            comment: '',
            runTargetSteps: false,
          },
        ],
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        name: 'Выключено',
        enabled: false,
        ownerId: null,
        event: { kind: 'created_closed' },
        conditions: [],
        onAutomation: false,
        steps: [
          {
            kind: 'transition',
            condition: null,
            target: { subject: { kind: 'self' }, where: [] },
            to: {
              kind: 'button',
              typeId: '20000000-0000-4000-8000-000000000001',
              transitionId: '30000000-0000-4000-8000-000000000001',
            },
            writes: [],
            comment: '',
            runTargetSteps: false,
          },
        ],
      },
    ];

    expect(autoRuleNamesForTransition(rules, '30000000-0000-4000-8000-000000000001')).toEqual([
      'Автоперевод',
    ]);
    expect(autoRuleNamesForTransition(rules, '30000000-0000-4000-8000-000000000099')).toEqual([]);
  });
});
