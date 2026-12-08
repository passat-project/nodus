import { describe, expect, it, vi } from 'vitest';
import { REGISTRY_EVENTS, type DomainEvent, type WorkflowRule } from '@nodus/contracts';

import {
  RegistryRowCreatedRuleHandler,
  RegistryRowDeletedRuleHandler,
  RegistryRowUpdatedRuleHandler,
  RuleEventWriter,
} from './workflow-rule-events.handler.js';
import { WorkflowRulesRepository } from './workflow-rules.repository.js';

const REGISTRY_A = '00000000-0000-4000-8000-000000000301';
const REGISTRY_B = '00000000-0000-4000-8000-000000000302';
const ROW_ID = '00000000-0000-4000-8000-000000000303';
const WORKFLOW_1 = '00000000-0000-4000-8000-000000000311';
const WORKFLOW_2 = '00000000-0000-4000-8000-000000000312';
const EVENT_ID = '00000000-0000-4000-8000-000000000321';
const RULE_1 = '00000000-0000-4000-8000-000000000331';
const RULE_2 = '00000000-0000-4000-8000-000000000332';
const RULE_3 = '00000000-0000-4000-8000-000000000333';
const RULE_4 = '00000000-0000-4000-8000-000000000334';
const STEP_ID = '00000000-0000-4000-8000-000000000341';

/** Собирает минимальное правило реестра для проверки фильтрации и постановки в очередь. */
function makeRegistryRule(
  id: string,
  kind: 'registry_row_created' | 'registry_row_updated' | 'registry_row_deleted',
  registryId = REGISTRY_A,
  enabled = true,
): WorkflowRule {
  return {
    id,
    name: `Правило ${id}`,
    enabled,
    ownerId: null,
    event: { kind, registryId },
    conditions: [],
    steps: [
      {
        kind: 'notify',
        id: STEP_ID,
        condition: null,
        recipients: [],
        text: { kind: 'text', text: 'Уведомление' },
      },
    ],
    onAutomation: false,
  };
}

/** Создаёт писатель событий правил с заглушками очереди и репозитория. */
function makeWriter(candidates: Array<{ workflowId: string; rule: WorkflowRule }>) {
  const queue = { enqueue: vi.fn(async () => undefined) };
  const repo = {
    rulesForRegistry: vi.fn(async () => candidates),
  };
  const logger = { setContext: vi.fn() };
  const writer = new RuleEventWriter(
    repo as unknown as WorkflowRulesRepository,
    queue as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    logger as never,
  );
  return { writer, repo, queue };
}

/** Создаёт доменное событие строки реестра. */
function makeEvent(
  type: string,
  payload: Record<string, unknown> = { registryId: REGISTRY_A, rowId: ROW_ID },
): DomainEvent<Record<string, unknown>> {
  return {
    id: EVENT_ID,
    type,
    createdAt: '2026-12-03T10:00:00.000Z',
    actorId: null,
    payload,
  };
}

describe('обработчики и репозиторий правил реестров (#636)', () => {
  it('RegistryRowCreated/Updated/DeletedRuleHandler передают событие в RuleEventWriter', async () => {
    const { writer, repo, queue } = makeWriter([
      { workflowId: WORKFLOW_1, rule: makeRegistryRule('r1', 'registry_row_created') },
      {
        workflowId: WORKFLOW_1,
        rule: makeRegistryRule('r2', 'registry_row_created', REGISTRY_A, false),
      },
      { workflowId: WORKFLOW_2, rule: makeRegistryRule('r3', 'registry_row_created') },
    ]);

    const createdHandler = new RegistryRowCreatedRuleHandler(writer);
    expect(RegistryRowCreatedRuleHandler.eventType).toBe(REGISTRY_EVENTS.ROW_CREATED);
    await createdHandler.handle(makeEvent(REGISTRY_EVENTS.ROW_CREATED));

    expect(repo.rulesForRegistry).toHaveBeenCalledWith(REGISTRY_A, 'registry_row_created');
    expect(queue.enqueue).toHaveBeenCalledWith([
      {
        workflowId: WORKFLOW_1,
        ruleIds: ['r1'],
        recordKind: 'registry_row',
        recordId: ROW_ID,
        eventId: EVENT_ID,
      },
      {
        workflowId: WORKFLOW_2,
        ruleIds: ['r3'],
        recordKind: 'registry_row',
        recordId: ROW_ID,
        eventId: EVENT_ID,
      },
    ]);

    const updatedHandler = new RegistryRowUpdatedRuleHandler(writer);
    expect(RegistryRowUpdatedRuleHandler.eventType).toBe(REGISTRY_EVENTS.ROW_UPDATED);
    await updatedHandler.handle(makeEvent(REGISTRY_EVENTS.ROW_UPDATED));
    expect(repo.rulesForRegistry).toHaveBeenLastCalledWith(REGISTRY_A, 'registry_row_updated');

    const deletedHandler = new RegistryRowDeletedRuleHandler(writer);
    expect(RegistryRowDeletedRuleHandler.eventType).toBe(REGISTRY_EVENTS.ROW_DELETED);
    await deletedHandler.handle(makeEvent(REGISTRY_EVENTS.ROW_DELETED));
    expect(repo.rulesForRegistry).toHaveBeenLastCalledWith(REGISTRY_A, 'registry_row_deleted');
  });

  it('игнорирует событие реестра без registryId или rowId', async () => {
    const { writer, repo, queue } = makeWriter([]);
    await writer.write(makeEvent(REGISTRY_EVENTS.ROW_CREATED, { registryId: REGISTRY_A }));
    await writer.write(makeEvent(REGISTRY_EVENTS.ROW_UPDATED, { rowId: ROW_ID }));

    expect(repo.rulesForRegistry).not.toHaveBeenCalled();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('WorkflowRulesRepository.rulesForRegistry отбирает только опубликованные правила нужного реестра и события', async () => {
    const prisma = {
      workflow: {
        findMany: vi.fn(async () => [
          {
            id: WORKFLOW_1,
            rules: [
              makeRegistryRule(RULE_1, 'registry_row_updated', REGISTRY_A),
              makeRegistryRule(RULE_2, 'registry_row_created', REGISTRY_A),
              makeRegistryRule(RULE_3, 'registry_row_updated', REGISTRY_B),
              { broken: true },
            ],
          },
          {
            id: WORKFLOW_2,
            rules: [makeRegistryRule(RULE_4, 'registry_row_updated', REGISTRY_A)],
          },
        ]),
      },
    };
    const repository = new WorkflowRulesRepository(prisma as never);
    const result = await repository.rulesForRegistry(REGISTRY_A, 'registry_row_updated');

    expect(prisma.workflow.findMany).toHaveBeenCalledWith({
      where: { publishedAt: { not: null }, ownerId: null },
      select: { id: true, rules: true },
      orderBy: { id: 'asc' },
    });
    expect(result.map((item) => ({ workflowId: item.workflowId, id: item.rule.id }))).toEqual([
      { workflowId: WORKFLOW_1, id: RULE_1 },
      { workflowId: WORKFLOW_2, id: RULE_4 },
    ]);
  });
});
