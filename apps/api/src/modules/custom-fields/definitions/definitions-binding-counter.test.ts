import { describe, expect, it, vi } from 'vitest';

import { DefinitionsBindingService } from './definitions-binding.service.js';

const DEF_ID = '00000000-0000-4000-8000-000000000801';
const SERIES_ID = '00000000-0000-4000-8000-000000000802';
const PT_ID = '00000000-0000-4000-8000-000000000803';

function makeBindingFixture() {
  const row = {
    id: DEF_ID,
    number: 1,
    type: 'counter',
    name: 'Счётчик',
    hint: null,
    settings: {},
    dictionaryId: null,
    defaultValue: null,
    reportIndexed: false,
    isCompany: false,
    employeeCard: false,
    requiredOnInvite: false,
    sortOrder: 0,
    numberSeriesId: SERIES_ID,
    companyValue: null,
    bindings: [] as { targetKind: string; targetId: string }[],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const definitions = {
    lockRegistry: vi.fn(async () => undefined),
    findById: vi.fn(async () => row),
    bindTarget: vi.fn(async () => undefined),
    unbindTarget: vi.fn(async () => undefined),
  };
  const mapper = { toDto: vi.fn(async () => ({ id: DEF_ID })) };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const catalog = { existsActive: vi.fn(async () => true) };
  const targets = { projectTypes: vi.fn(async () => [{ id: PT_ID }]) };
  const formCleaner = { removeFieldFromForm: vi.fn(async () => undefined) };
  const processTypeCleaner = { removeFieldFromCreationForms: vi.fn(async () => undefined) };
  const logger = { setContext: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const counterRules = {
    ruleOf: vi.fn(async () => ({
      containers: [],
      period: 'none',
      template: [],
      startValue: 1,
      step: 1,
    })),
    assertReachable: vi.fn(async () => undefined),
    assertTriggers: vi.fn(),
    applyOnCreate: vi.fn(async () => undefined),
  };
  const service = new DefinitionsBindingService(
    definitions as never,
    mapper as never,
    txRunner as never,
    eventBus as never,
    catalog as never,
    targets as never,
    formCleaner as never,
    processTypeCleaner as never,
    logger as never,
    counterRules as never,
  );
  return { service, definitions, counterRules };
}

/** Проверки правил счётчиков при `bind` и `lockRegistry` при `unbind` (W10-08). */
describe('DefinitionsBindingService — счётчики и lockRegistry в unbind', () => {
  it('bind счётчика к project-type проверяет CounterRuleService и ставит numberOnCreate = true', async () => {
    const { service, counterRules } = makeBindingFixture();
    await service.bind(DEF_ID, 'project-type', PT_ID, 'actor-1');
    expect(counterRules.assertReachable).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ projectTypeIds: [PT_ID] }),
    );
    expect(counterRules.assertTriggers).toHaveBeenCalledWith(
      expect.any(Object),
      [PT_ID],
      expect.objectContaining({ projectTypeIds: [PT_ID] }),
    );
    expect(counterRules.applyOnCreate).toHaveBeenCalledWith(expect.anything(), DEF_ID, [PT_ID]);
  });

  it('unbind берёт lockRegistry перед снятием привязки', async () => {
    const { service, definitions } = makeBindingFixture();
    await service.unbind(DEF_ID, 'project-type', PT_ID, 'actor-1');
    expect(definitions.lockRegistry).toHaveBeenCalledTimes(1);
  });
});
