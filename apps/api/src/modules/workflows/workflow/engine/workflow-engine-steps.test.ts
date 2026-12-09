import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { parseRules } from '../transition-rules.js';
import { TX, USER, setup, transition } from './workflow-engine.test-helper.js';

/** Шаги кнопок в движке (#634): после журнала нажатия, от имени системы.
 *  Перевод шагом или правилом (`automation`) условий «кто» не спрашивает, а
 *  шаги кнопки цели запускает только с явной отметкой. */

const withSteps = () =>
  transition({
    rules: parseRules({
      conditions: [{ kind: 'role_in', roles: ['assignee'] }],
      steps: [{ kind: 'assign_number' }],
    }),
  });

describe('WorkflowEngine — шаги кнопки (#634)', () => {
  it('переход исполняет шаги после журнала, владелец — кнопка-переход', async () => {
    const { engine, records, steps } = setup([withSteps()]);

    await engine.execute(TX, 't1', 'task', USER, { transitionId: 'tr' });

    expect(steps.run).toHaveBeenCalledWith(
      TX,
      [{ kind: 'assign_number' }],
      expect.objectContaining({
        host: { kind: 'task', id: 't1' },
        owner: { kind: 'button', buttonKind: 'transition', id: 'tr', name: 'Завершить' },
        depth: 0,
      }),
    );
    expect(records.insert.mock.invocationCallOrder[0]).toBeLessThan(
      steps.run.mock.invocationCallOrder[0]!,
    );
  });

  it('automation без отметки «запускать»: невидимая актору кнопка исполняется, шаги не зовутся', async () => {
    const hidden = transition({
      rules: parseRules({
        conditions: [{ kind: 'role_in', roles: ['creator'] }],
        steps: [{ kind: 'assign_number' }],
      }),
    });
    const { engine, adapter, steps } = setup([hidden]);

    // Обычное нажатие — отказ: роль не та (условия «кто»).
    await expect(
      engine.execute(TX, 't1', 'task', USER, { transitionId: 'tr' }),
    ).rejects.toMatchObject({ code: ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED });

    await engine.execute(
      TX,
      't1',
      'task',
      USER,
      { transitionId: 'tr' },
      { automation: { depth: 1, runSteps: false } },
    );
    expect(adapter.applyStage).toHaveBeenCalledTimes(1);
    expect(steps.run).not.toHaveBeenCalled();
  });

  it('automation с отметкой «запускать»: шаги цели зовутся с глубиной каскада', async () => {
    const hidden = transition({
      rules: parseRules({
        conditions: [{ kind: 'role_in', roles: ['creator'] }],
        steps: [{ kind: 'assign_number' }],
      }),
    });
    const { engine, steps } = setup([hidden]);

    await engine.execute(
      TX,
      't1',
      'task',
      USER,
      { transitionId: 'tr' },
      { automation: { depth: 1, runSteps: true, chain: 2 } },
    );

    expect(steps.run).toHaveBeenCalledWith(
      TX,
      [{ kind: 'assign_number' }],
      expect.objectContaining({
        owner: { kind: 'button', buttonKind: 'transition', id: 'tr', name: 'Завершить' },
        depth: 1,
        chain: 2,
      }),
    );
  });

  it('коллективную кнопку автоматика не нажимает — отказ blocked', async () => {
    // Отметки ставит человек: шаг правила или кнопки получает причину
    // `blocked`, а не «переход по большинству» от имени системы (#448).
    const collective = transition({
      press: {
        sources: [{ kind: 'coexecutors' }],
        quorum: { kind: 'all' },
        order: 'parallel',
        excludeAuthor: true,
      },
    });
    const { engine, adapter } = setup([collective]);

    await expect(
      engine.execute(
        TX,
        't1',
        'task',
        USER,
        { transitionId: 'tr' },
        { automation: { depth: 1, runSteps: false } },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
      details: { reasons: [] },
    });
    expect(adapter.applyStage).not.toHaveBeenCalled();
  });
});
