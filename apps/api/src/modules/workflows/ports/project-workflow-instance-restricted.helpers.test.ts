import { describe, expect, it } from 'vitest';
import { ErrorCode, type WorkflowDocument } from '@nodus/contracts';

import { assertRestrictedEditorRulesPreserved } from './project-workflow-instance-restricted.helpers.js';

const S1 = '33333333-3333-4333-8333-333333333333';
const S2 = '44444444-4444-4444-8444-444444444444';
const S3 = '55555555-5555-4555-8555-555555555555';
const TR1 = '66666666-6666-4666-8666-666666666666';

/** Собирает стадию маршрута для тестов ограниченного редактора. */
function makeStage(
  id: string,
  opts: { initial?: boolean; closed?: boolean; order: number },
): WorkflowDocument['stages'][number] {
  return {
    id,
    code: null,
    name: id,
    color: opts.closed ? 'success' : 'info',
    systemState: opts.closed ? 'closed' : 'active',
    outcome: opts.closed ? 'success' : null,
    resultIssued: false,
    readOnlyFields: [],
    isInitial: Boolean(opts.initial),
    sortOrder: opts.order,
  };
}

/** Базовая пара `loaded` + `doc` со строгой финальной стадией `S2`. */
function basePair() {
  const loaded = {
    id: '22222222-2222-4222-8222-222222222222',
    stages: [makeStage(S1, { initial: true, order: 0 }), makeStage(S2, { closed: true, order: 1 })],
    transitions: [
      {
        id: TR1,
        name: 'Закрыть',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary' as const,
        intent: 'action' as const,
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'permission', permission: 'project.manage' }],
          validators: [],
          steps: [],
        },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' as const },
        press: null,
      },
    ],
    actions: [] as unknown[],
  };
  const doc: WorkflowDocument = {
    stages: [makeStage(S1, { initial: true, order: 0 }), makeStage(S2, { closed: true, order: 1 })],
    transitions: [
      {
        id: TR1,
        code: null,
        name: 'Закрыть',
        fromStageId: S1,
        toStageId: S2,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'permission', permission: 'project.manage' }],
          validators: [],
          steps: [],
        },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
        press: null,
      },
    ],
    actions: [],
    rules: [],
    layout: { stages: {}, transitions: {} },
  };
  return { loaded, doc };
}

describe('assertRestrictedEditorRulesPreserved — закрытие обходов Round 6', () => {
  it('отклоняет 403 при попытке обойти защищённую стадию через `route_if` на новом переходе', () => {
    const { loaded, doc } = basePair();
    doc.stages.push(makeStage(S3, { order: 2 }));
    doc.transitions.push({
      id: 'new:bypass-route-if',
      code: null,
      name: 'Обход',
      fromStageId: S1,
      toStageId: S3,
      display: 'button',
      intent: 'action',
      sortOrder: 1,
      rules: {
        conditions: [],
        validators: [],
        steps: [{ kind: 'route_if', when: 'approver_is_actor', toStageId: S2 } as never],
      },
      form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      press: null,
    });
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 при добавлении шага `kind: transition` в новое действие или правило', () => {
    const { loaded, doc } = basePair();
    doc.actions = [
      {
        id: 'new:action-bypass',
        code: null,
        name: 'Скрытый переход',
        stageId: S1,
        display: 'button',
        sortOrder: 0,
        rules: {
          conditions: [],
          validators: [],
          steps: [
            {
              kind: 'transition',
              target: { subject: { kind: 'self' }, where: [] },
              to: { kind: 'close', outcome: 'success' },
            } as never,
          ],
        },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      },
    ];
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 при попытке перенести `isInitial` на закрытую стадию без workflow.manage', () => {
    const { loaded, doc } = basePair();
    doc.stages[0]!.isInitial = false;
    doc.stages[1]!.isInitial = true;
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 при выносе `transition` из `for_each` или снятии `for_each.condition`', () => {
    const { loaded, doc } = basePair();
    const innerTr = {
      kind: 'transition',
      target: { subject: { kind: 'self' }, where: [] },
      to: { kind: 'close', outcome: 'success' },
    };
    const wrapped = {
      kind: 'for_each',
      condition: { kind: 'formula', formula: { kind: 'literal', value: false } },
      target: { subject: { kind: 'project_tasks' }, where: [] },
      steps: [innerTr],
    };
    loaded.actions = [
      {
        id: 'act-1',
        name: 'Пакетный переход',
        stageId: S1,
        display: 'button' as const,
        sortOrder: 0,
        rules: { conditions: [], validators: [], steps: [wrapped as never] },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' as const },
      },
    ];
    doc.actions = [
      {
        id: 'act-1',
        code: null,
        name: 'Пакетный переход',
        stageId: S1,
        display: 'button',
        sortOrder: 0,
        rules: { conditions: [], validators: [], steps: [innerTr as never] },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      },
    ];
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 при переносе действия с шагом `transition` на другую стадию', () => {
    const { loaded, doc } = basePair();
    const step = {
      kind: 'transition',
      target: { subject: { kind: 'self' }, where: [] },
      to: { kind: 'close', outcome: 'success' },
    };
    loaded.actions = [
      {
        id: 'act-late',
        name: 'Поздний шаг',
        stageId: S2,
        display: 'button' as const,
        sortOrder: 0,
        rules: { conditions: [], validators: [], steps: [step as never] },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' as const },
      },
    ];
    doc.actions = [
      {
        id: 'act-late',
        code: null,
        name: 'Поздний шаг',
        stageId: S1,
        display: 'button',
        sortOrder: 0,
        rules: { conditions: [], validators: [], steps: [step as never] },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      },
    ];
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 при отключении `form` на переходе в закрытую стадию без workflow.manage', () => {
    const { loaded, doc } = basePair();
    loaded.transitions[0]!.rules = { conditions: [], validators: [], steps: [] };
    loaded.transitions[0]!.form = {
      enabled: true,
      sections: [],
      locks: [{ field: 'title', mode: 'required' } as never],
      windowWidth: 'normal',
    };
    doc.transitions[0]!.rules = { conditions: [], validators: [], steps: [] };
    doc.transitions[0]!.form = { enabled: false, sections: [], locks: [], windowWidth: 'normal' };
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 при добавлении выхода из закрытой стадии или нового глобального перехода (fromStageId: null)', () => {
    const { loaded, doc } = basePair();
    doc.transitions.push({
      id: 'new:reopen',
      code: null,
      name: 'Вернуть в работу',
      fromStageId: S2,
      toStageId: S1,
      display: 'button',
      intent: 'action',
      sortOrder: 1,
      rules: { conditions: [], validators: [], steps: [] },
      form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      press: null,
    });
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
    doc.transitions[1]!.fromStageId = null;
    expect(() => assertRestrictedEditorRulesPreserved(loaded as never, [], doc)).toThrowError(
      expect.objectContaining({ code: ErrorCode.FORBIDDEN }),
    );
  });

  it('отклоняет 403 когда редактор чужого проекта (`canManageProject: false`) выдаёт себе права в `conditions` или добавляет `doc.rules`', () => {
    const { loaded, doc } = basePair();
    doc.stages.push(makeStage(S3, { order: 2 }));
    doc.transitions.push({
      id: 'new:self-grant',
      code: null,
      name: 'Перевести',
      fromStageId: S1,
      toStageId: S3,
      display: 'button',
      intent: 'action',
      sortOrder: 1,
      rules: {
        conditions: [{ kind: 'permission', permission: 'project.setup.manage' } as never],
        validators: [],
        steps: [],
      },
      form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      press: null,
    });
    expect(() =>
      assertRestrictedEditorRulesPreserved(loaded as never, [], doc, 'u-setup', false),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.FORBIDDEN }));
    // Проверяем запрет не-управленческих `conditions` на новом действии и запрет добавления `doc.rules`.
    const { loaded: l2, doc: d2 } = basePair();
    d2.actions = [
      {
        id: 'new:a',
        code: null,
        name: 'Действие',
        stageId: S1,
        display: 'button',
        sortOrder: 0,
        rules: {
          conditions: [{ kind: 'permission', permission: 'project.setup.manage' } as never],
          validators: [],
          steps: [],
        },
        form: { enabled: false, sections: [], locks: [], windowWidth: 'normal' },
      },
    ];
    expect(() =>
      assertRestrictedEditorRulesPreserved(l2 as never, [], d2, 'u-setup', false),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.FORBIDDEN }));
    const { loaded: l3, doc: d3 } = basePair();
    d3.rules = [{ id: 'r1', ownerId: 'u-setup', name: 'R', enabled: true } as never];
    expect(() =>
      assertRestrictedEditorRulesPreserved(l3 as never, [], d3, 'u-setup', false),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.FORBIDDEN }));
  });
});
