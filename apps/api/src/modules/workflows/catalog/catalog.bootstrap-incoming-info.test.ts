import { describe, expect, it } from 'vitest';

import { setup, wfId } from './catalog-bootstrap.test-helper.js';

const INCOMING_INFO = wfId('letter.incoming_info');

describe('CatalogBootstrap — информационное письмо (#463)', () => {
  it('ревизия 11: второй входящий тип «Информационное письмо» — серия «Вх» общая (#463)', async () => {
    const { bootstrap, repo } = setup({
      workflows: { 'letter.incoming_info': { customizedAt: null, catalogRevision: 0 } },
      emptyWorkflows: [INCOMING_INFO],
    });
    await bootstrap.ensure();

    expect(repo.ensureType).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        code: 'letter-incoming-info',
        name: 'Информационное письмо',
        category: 'letter',
        direction: 'incoming',
        config: expect.objectContaining({ numbering: { seriesId: 'series-letter-incoming' } }),
      }),
    );
    expect(repo.ensureWorkflow).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ code: 'letter.incoming_info', kind: 'letter' }),
    );

    const stages = repo.createStage.mock.calls
      .filter((call) => call[1] === INCOMING_INFO)
      .map((call) => call[2]);
    expect(stages).toEqual([
      'new',
      'on_resolution',
      'acquainting',
      'acquainted',
      'not_registered',
      'registered_by_mistake',
    ]);
    const transitions = repo.createTransition.mock.calls
      .filter((call) => call[1] === INCOMING_INFO)
      .map((call) => call[2]);
    expect(transitions).toEqual([
      'register',
      'close_unregistered',
      'cancel_registration',
      'to_acquaint',
      'acquainted',
    ]);

    // Оба входящих типа берут одну серию: счётчик «Вх-ГГГГ/N» на направление общий.
    const configOf = (code: string) =>
      repo.ensureType.mock.calls.find((call) => call[1].code === code)![1].config as {
        numbering?: { seriesId?: string };
      };
    expect(configOf('letter-incoming-info').numbering).toEqual(
      configOf('letter-incoming').numbering,
    );
  });
});
