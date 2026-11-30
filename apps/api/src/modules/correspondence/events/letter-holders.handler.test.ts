import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  WORKFLOW_EVENTS,
  type DomainEvent,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';

import {
  LetterHoldersHandler,
  LetterHoldersPublishedHandler,
  LetterHoldersRunner,
} from './letter-holders.handler.js';

/**
 * Держатели по событиям (#463, ADR-0026 п.2): событие письма — пересчёт в
 * своей транзакции; публикация маршрута — пачки живых писем по 100, чужая
 * категория не касается.
 */

const LETTER = '46300000-0000-4000-8000-000000000701';
const WORKFLOW = '46300000-0000-4000-8000-000000000702';
const TYPE = '46300000-0000-4000-8000-000000000703';

function event(payload: Record<string, unknown>): DomainEvent<Record<string, unknown>> {
  return { type: CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, payload } as unknown as DomainEvent<
    Record<string, unknown>
  >;
}

function setupRunner() {
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const holders = { recompute: vi.fn(async () => ({ added: [], removed: [] })) };
  const runner = new LetterHoldersRunner(txRunner as never, holders as never);
  return { runner, txRunner, holders };
}

function published(payload: Record<string, unknown> = {}): DomainEvent<WorkflowPublishedPayload> {
  return {
    type: WORKFLOW_EVENTS.PUBLISHED,
    payload: {
      workflowId: WORKFLOW,
      typeIds: [TYPE],
      version: 2,
      category: 'letter',
      moves: [],
      restates: [],
      ...payload,
    },
  } as unknown as DomainEvent<WorkflowPublishedPayload>;
}

function setupPublished(pages: { id: string }[][]) {
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const letters = {
    liveByWorkflowPage: vi.fn(async () => pages.shift() ?? []),
  };
  const holders = { recompute: vi.fn(async () => ({ added: [], removed: [] })) };
  const handler = new LetterHoldersPublishedHandler(
    txRunner as never,
    letters as never,
    holders as never,
  );
  return { handler, txRunner, letters, holders };
}

describe('LetterHoldersRunner (#463)', () => {
  it('события сбора письма входят в набор пересчёта держателей', () => {
    // Ждущие отметки — держатели «требует моего действия»: прогресс, старт,
    // сдача, возврат и блокировка кворума обязаны пересчитывать проекцию.
    expect([...LetterHoldersHandler.eventTypes]).toEqual(
      expect.arrayContaining([
        CORRESPONDENCE_EVENTS.LETTER_PRESS_UPDATED,
        CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED,
        CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED,
        CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED,
        CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED,
      ]),
    );
  });

  it('событие письма — пересчёт в своей транзакции', async () => {
    const kit = setupRunner();
    await kit.runner.run(event({ letterId: LETTER }));
    expect(kit.txRunner.run).toHaveBeenCalledTimes(1);
    expect(kit.holders.recompute).toHaveBeenCalledWith({}, LETTER);
  });

  it('битый payload — без транзакции', async () => {
    const kit = setupRunner();
    await kit.runner.run(event({}));
    expect(kit.txRunner.run).not.toHaveBeenCalled();
  });
});

describe('LetterHoldersPublishedHandler (#463)', () => {
  it('чужая категория — ничего не делает', async () => {
    const kit = setupPublished([]);
    await kit.handler.handle(published({ category: 'task' }));
    expect(kit.letters.liveByWorkflowPage).not.toHaveBeenCalled();
    expect(kit.holders.recompute).not.toHaveBeenCalled();
  });

  it('маршрут письма — все живые письма пачками по 100, своя транзакция на пачку', async () => {
    const first = Array.from({ length: 100 }, (_, index) => ({ id: `l-${index}` }));
    const second = [{ id: 'l-last' }];
    const kit = setupPublished([first, second]);
    await kit.handler.handle(published());
    expect(kit.letters.liveByWorkflowPage).toHaveBeenNthCalledWith(1, WORKFLOW, null, 100);
    expect(kit.letters.liveByWorkflowPage).toHaveBeenNthCalledWith(2, WORKFLOW, 'l-99', 100);
    expect(kit.txRunner.run).toHaveBeenCalledTimes(2);
    expect(kit.holders.recompute).toHaveBeenCalledTimes(101);
    expect(kit.holders.recompute).toHaveBeenLastCalledWith({}, 'l-last');
  });

  it('писем нет — один запрос и выход', async () => {
    const kit = setupPublished([[]]);
    await kit.handler.handle(published());
    expect(kit.txRunner.run).not.toHaveBeenCalled();
    expect(kit.holders.recompute).not.toHaveBeenCalled();
  });
});
