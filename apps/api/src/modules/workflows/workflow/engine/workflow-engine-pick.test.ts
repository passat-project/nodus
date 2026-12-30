import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { parseForm } from '../transition-form.js';
import { parseRules, type TransitionDef } from '../transition-rules.js';
import { DONE, TX, USER, setup, transition } from './workflow-engine.test-helper.js';

/**
 * Исполняемая кнопка при выборе по целевой стадии (DnD) — #866, AUD-008:
 * окно и замки относятся к той же кнопке, чьи гейты прошли. Заменная кнопка
 * без обязательного окна допустима; с обязательным — отказ 422. Гварды
 * коллективного нажатия (#448) проверяют ту же исполняемую кнопку: сбор не
 * исполняется автоматикой и не исполняется человеком без кворума.
 */

const gateFails = () =>
  parseRules({
    conditions: [{ kind: 'role_in', roles: ['assignee'] }],
    validators: [{ kind: 'result_present' }],
  });

/** Коллективная кнопка (#434): переход выполняет движок при кворуме сбора. */
const collective = (partial: Partial<TransitionDef> = {}): TransitionDef =>
  transition({
    ...partial,
    press: {
      sources: [{ kind: 'coexecutors' }],
      quorum: { kind: 'all' },
      order: 'parallel',
      excludeAuthor: true,
    },
  });

/** Два перехода на один итог: первый не проходит гейт, второй — сбор. */
const toClosed = (): TransitionDef[] => [
  transition({ id: 'first', sortOrder: 0, rules: gateFails() }),
  collective({ id: 'second', sortOrder: 1 }),
];

const CLOSED = { systemState: 'closed', outcome: 'success' } as const;

const lockOf = (key: string) => ({ key, editors: 'none' as const });

describe('WorkflowEngine — исполняемая кнопка при DnD (#866, AUD-008)', () => {
  it('заменная кнопка с обязательным окном — 422, переход не выполнен', async () => {
    const { engine, adapter, records } = setup([
      transition({ id: 'first', sortOrder: 0, rules: gateFails() }),
      transition({
        id: 'second',
        sortOrder: 1,
        form: parseForm({
          enabled: true,
          sections: [{ kind: 'comment', label: 'Причина', required: true }],
        }),
      }),
    ]);

    await expect(engine.execute(TX, 't1', 'task', USER, { stageId: DONE })).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      details: { transitionId: 'second', missing: ['comment'] },
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
    expect(adapter.applyLocks).not.toHaveBeenCalled();
    expect(records.insert).not.toHaveBeenCalled();
  });

  it('исполнена вторая кнопка: её замки, замки первой не применены', async () => {
    const firstLock = lockOf('priority');
    const secondLock = lockOf('deadline');
    const { engine, adapter } = setup([
      transition({
        id: 'first',
        name: 'Первая',
        sortOrder: 0,
        rules: gateFails(),
        form: parseForm({ enabled: true, sections: [], locks: [firstLock] }),
      }),
      transition({
        id: 'second',
        name: 'Вторая',
        sortOrder: 1,
        form: parseForm({ enabled: true, sections: [], locks: [secondLock] }),
      }),
    ]);

    const result = await engine.execute(TX, 't1', 'task', USER, { stageId: DONE });

    expect(result.stage.id).toBe(DONE);
    expect(adapter.applyStage).toHaveBeenCalledWith(
      TX,
      't1',
      expect.objectContaining({ id: DONE }),
      'bob',
      expect.objectContaining({ transitionId: 'second' }),
    );
    expect(adapter.applyLocks).toHaveBeenCalledTimes(1);
    expect(adapter.applyLocks).toHaveBeenCalledWith(TX, 't1', 'bob', [secondLock], {
      transitionId: 'second',
      transitionName: 'Вторая',
      targetSystemState: 'closed',
    });
  });

  it('выбор по transitionId не переигрывается на другую кнопку', async () => {
    const { engine, adapter, records } = setup([
      transition({ id: 'chosen', sortOrder: 0, rules: gateFails() }),
      transition({ id: 'other', sortOrder: 1 }),
    ]);

    await expect(
      engine.execute(TX, 't1', 'task', USER, { transitionId: 'chosen' }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED });
    expect(adapter.applyStage).not.toHaveBeenCalled();
    expect(records.insert).not.toHaveBeenCalled();
  });
});

describe('WorkflowEngine — коллективная запасная кнопка (#448)', () => {
  it('автоматика не исполняет запасную кнопку-сбор — отказ blocked', async () => {
    // Шаг правила/кнопки выбрал итог: первый переход гейт не прошёл, движок
    // исполняет второй — сбор. Отметки ставят люди, а не система.
    const { engine, adapter } = setup(toClosed());

    await expect(
      engine.execute(TX, 't1', 'task', USER, CLOSED, {
        automation: { depth: 1, runSteps: false },
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
      details: { reasons: [] },
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
  });

  it('человек не исполняет запасную кнопку-сбор без кворума — отказ', async () => {
    const { engine, adapter, records } = setup(toClosed());

    await expect(engine.execute(TX, 't1', 'task', USER, CLOSED)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
    expect(records.insert).not.toHaveBeenCalled();
  });

  it('первая коллективная с проваленным гейтом уступает обычной запасной (#1109)', async () => {
    const { engine, adapter } = setup([
      collective({ id: 'collect', sortOrder: 0, rules: gateFails() }),
      transition({ id: 'fallback', sortOrder: 1 }),
    ]);

    const result = await engine.execute(TX, 't1', 'task', USER, CLOSED);

    expect(result.stage.id).toBe(DONE);
    expect(adapter.applyStage).toHaveBeenCalledWith(
      TX,
      't1',
      expect.objectContaining({ id: DONE }),
      'bob',
      expect.objectContaining({ transitionId: 'fallback' }),
    );
  });

  it('кворум собран: запасную кнопку-сбор исполняет движок', async () => {
    const { engine, adapter } = setup(toClosed());

    const result = await engine.execute(TX, 't1', 'task', USER, CLOSED, {
      pressCompletion: true,
    });

    expect(result.stage.id).toBe(DONE);
    expect(adapter.applyStage).toHaveBeenCalledWith(
      TX,
      't1',
      expect.objectContaining({ id: DONE }),
      'bob',
      expect.objectContaining({ transitionId: 'second' }),
    );
  });

  it('без сбора запасная кнопка исполняется как раньше', async () => {
    const { engine, adapter } = setup([
      transition({ id: 'first', sortOrder: 0, rules: gateFails() }),
      transition({ id: 'second', sortOrder: 1 }),
    ]);

    const result = await engine.execute(TX, 't1', 'task', USER, CLOSED);

    expect(result.stage.id).toBe(DONE);
    expect(adapter.applyStage).toHaveBeenCalledWith(
      TX,
      't1',
      expect.objectContaining({ id: DONE }),
      'bob',
      expect.objectContaining({ transitionId: 'second' }),
    );
  });

  it('коллективная с проваленным гейтом + обычная с обязательным окном → 422 (#1109)', async () => {
    const { engine, adapter, records } = setup([
      collective({ id: 'collect', sortOrder: 0, rules: gateFails() }),
      transition({
        id: 'fallback',
        sortOrder: 1,
        form: parseForm({
          enabled: true,
          sections: [{ kind: 'comment', label: 'Причина', required: true }],
        }),
      }),
    ]);

    await expect(engine.execute(TX, 't1', 'task', USER, CLOSED)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      details: { transitionId: 'fallback', missing: ['comment'] },
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
    expect(records.insert).not.toHaveBeenCalled();
  });

  it('коллективная с пройденным гейтом без кворума + обычная → отказ NOT_ALLOWED без подмены (#1109)', async () => {
    const { engine, adapter, records } = setup([
      collective({ id: 'collect', sortOrder: 0 }),
      transition({ id: 'fallback', sortOrder: 1 }),
    ]);

    await expect(engine.execute(TX, 't1', 'task', USER, CLOSED)).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
    expect(records.insert).not.toHaveBeenCalled();
  });
});

describe('WorkflowEngine — валидация form.steps (#1109)', () => {
  it('отклоняет 422 неизвестный stepId и id не-интерактивного шага (notify)', async () => {
    const { engine, adapter, records } = setup([
      transition({
        id: 'tr-steps',
        rules: parseRules({
          conditions: [],
          validators: [],
          steps: [
            {
              kind: 'notify',
              id: 'notify-1',
              recipients: [{ kind: 'record', role: 'assignee' }],
              text: { kind: 'text', text: 'Уведомление' },
            },
          ],
        }),
      }),
    ]);

    await expect(
      engine.execute(
        TX,
        't1',
        'task',
        USER,
        { transitionId: 'tr-steps' },
        { form: { steps: { 'notify-1': {}, 'missing-step': {} } } },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      details: {
        transitionId: 'tr-steps',
        missing: [],
        unexpected: ['steps.notify-1', 'steps.missing-step'],
      },
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
    expect(records.insert).not.toHaveBeenCalled();
  });
});
