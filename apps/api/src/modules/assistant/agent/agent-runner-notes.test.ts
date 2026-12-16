import { describe, expect, it } from 'vitest';

import type { LlmStreamEvent } from '../providers/llm-provider.port.js';
import { build, drain, params } from './fixtures/runner-harness.js';

/**
 * Ход работы агента (#1422): текст шага, закончившегося вызовами, — реплика,
 * а не ответ. Реплика объявляется ДО строк вызовов (лента ставит вызовы под
 * ней), хранится в сообщении и переживает сбой прогона; вызовы несут номер
 * шага; финал отдаёт итоговые реплики и длительность работы.
 */

function toolCall(id: string, name = 'tasks.list', args = '{}'): LlmStreamEvent {
  return { type: 'tool_call', call: { id, type: 'function', function: { name, arguments: args } } };
}

const callsDone: LlmStreamEvent = { type: 'done', finishReason: 'tool_calls' };
const stop: LlmStreamEvent = { type: 'done', finishReason: 'stop' };

describe('AgentRunnerService: реплики хода работы (#1422)', () => {
  it('реплика перед вызовом: событие до строки вызова, шаг у вызова, финал с ходом и длительностью', async () => {
    const { runner, bus, fake } = build([
      [{ type: 'text.delta', text: 'Сейчас посмотрю задачи.' }, toolCall('call_a'), callsDone],
      [{ type: 'text.delta', text: 'Теперь уточню.' }, toolCall('call_b'), callsDone],
      [{ type: 'text.delta', text: 'У вас одна задача: №5 «Тест».' }, stop],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;
    const types = events.map((event) => event.type);

    const notes = events
      .filter((event) => event.type === 'message.note')
      .map((event) => event.data);
    expect(notes).toEqual([
      { step: 1, text: 'Сейчас посмотрю задачи.' },
      { step: 2, text: 'Теперь уточню.' },
    ]);
    // Порядок потока: текст реплики → её объявление → строка вызова того же шага.
    const firstNote = types.indexOf('message.note');
    const firstTool = types.indexOf('tool.started');
    expect(types.indexOf('message.delta')).toBeLessThan(firstNote);
    expect(firstNote).toBeLessThan(firstTool);
    const started = events.filter((event) => event.type === 'tool.started');
    expect(started.map((event) => (event.data as { step?: number }).step)).toEqual([1, 2]);
    expect([...fake.toolCalls.values()].map((call) => call.step)).toEqual([1, 2]);

    const completed = events.find((event) => event.type === 'message.completed')?.data as {
      text: string;
      notes: unknown[];
      workMs: number;
    };
    expect(completed.text).toBe('У вас одна задача: №5 «Тест».');
    expect(completed.notes).toEqual(notes);
    expect(completed.workMs).toBeGreaterThanOrEqual(0);
    // В сообщении: ответ — только финальный текст, реплики — отдельно.
    expect(fake.messages[0]).toMatchObject({ text: 'У вас одна задача: №5 «Тест».', notes });
    // Реплика пишется в журнал: поток после переподключения восстановит ход.
    expect(fake.events.filter((event) => event.type === 'message.note')).toHaveLength(2);
    // Длительность в событии и в прогоне — одна и та же пара отметок.
    const run = fake.runs.get('run-1') as { startedAt: Date; finishedAt: Date };
    expect(completed.workMs).toBe(run.finishedAt.getTime() - run.startedAt.getTime());
  });

  it('шаг только открывает карточку: его текст — ответ, реплики нет', async () => {
    const answer = 'Задача №5 «Тест» в работе у Иванова, срок — пятница.';
    const { runner, bus, fake } = build([
      [
        { type: 'text.delta', text: answer },
        toolCall(
          'call_open',
          'ui.open_entity',
          '{"kind":"task","id":"11111111-1111-4111-8111-111111111111"}',
        ),
        callsDone,
      ],
      [{ type: 'text.delta', text: 'Карточка открыта.' }, stop],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    expect(events.some((event) => event.type === 'message.note')).toBe(false);
    expect(events.find((event) => event.type === 'message.completed')?.data).toMatchObject({
      text: answer,
      notes: [],
    });
    expect(fake.messages[0]).toMatchObject({ text: answer, notes: [] });
  });

  it('ответом стал текст раннего шага: в ходе остаются только реплики до него', async () => {
    const answer = 'Просрочены две задачи: №5 «Тест» и №7 «Смета», обе у Иванова.';
    const { runner, bus, fake } = build([
      [{ type: 'text.delta', text: 'Сейчас посмотрю.' }, toolCall('call_a'), callsDone],
      [{ type: 'text.delta', text: answer }, toolCall('call_b'), callsDone],
      [{ type: 'text.delta', text: 'Готово.' }, stop],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    const first = { step: 1, text: 'Сейчас посмотрю.' };
    expect(events.find((event) => event.type === 'message.completed')?.data).toMatchObject({
      text: answer,
      notes: [first],
    });
    // Текст-ответ не дублируется репликой, служебное «Готово.» в ленту не попадает.
    expect(fake.messages[0]).toMatchObject({ text: answer, notes: [first] });
  });

  it('при мягкой посадке после цикла реплики хода работы сохраняются и не теряются (#1422, #1562)', async () => {
    const loop: LlmStreamEvent[] = [
      { type: 'text.delta', text: 'Смотрю ещё раз.' },
      toolCall('call_loop'),
      callsDone,
    ];
    const { runner, bus, fake } = build([
      loop,
      loop,
      loop,
      [{ type: 'text.delta', text: 'Итоговый ответ по найденным задачам.' }, stop],
    ]);
    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    expect(events.at(-1)?.type).toBe('run.completed');
    const message = fake.messages[0]!;
    expect(message.errorCode).toBeNull();
    expect(message.text).toBe('Итоговый ответ по найденным задачам.');
    expect(message.notes.length).toBeGreaterThan(0);
    expect(message.notes[0]).toEqual({ step: 1, text: 'Смотрю ещё раз.' });
  });

  it('без сжатия workMs и run.finishedAt используют одну отметку времени даже при задержке записи (#1622)', async () => {
    const { runner, bus, fake } = build([[{ type: 'text.delta', text: 'Готово.' }, stop]]);
    const origFinish = fake.repo.finishMessage.getMockImplementation()!;
    fake.repo.finishMessage.mockImplementation(async (id, patch) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return origFinish(id, patch);
    });

    const streamDone = drain(bus);
    runner.start(params);
    const events = await streamDone;

    const completed = events.find((event) => event.type === 'message.completed')?.data as {
      workMs: number;
    };
    const run = fake.runs.get('run-1') as { startedAt: Date; finishedAt: Date };
    expect(completed.workMs).toBe(run.finishedAt.getTime() - run.startedAt.getTime());
  });
});
