import { describe, expect, it } from 'vitest';
import type { AssistantToolCall } from '@nodus/contracts';

import { buildWorkLog, formatWorkDuration, workLogActionCount } from './assistant-work-log.js';

/**
 * Ход работы (#1422): хронология «реплика → вызовы» по шагам прогона — тот
 * же порядок вживую и после перезагрузки; навигация `ui.open_entity` в ход
 * не входит; длительность — человеческой строкой.
 */

function tool(id: string, step: number, toolId = 'tasks.list'): AssistantToolCall {
  return {
    id,
    toolId,
    title: 'Задачи: список',
    step,
    status: 'done',
    args: null,
    resultPreview: null,
    durationMs: null,
    errorCode: null,
    href: null,
    hrefLabel: null,
  };
}

describe('buildWorkLog', () => {
  it('реплика шага идёт ПЕРЕД его вызовами, шаги — по возрастанию', () => {
    const items = buildWorkLog(
      [
        { step: 2, text: 'Теперь проверю письма.' },
        { step: 1, text: 'Сейчас посмотрю задачи.' },
      ],
      [tool('c', 2), tool('a', 1), tool('b', 1)],
    );
    expect(
      items.map((item) => (item.kind === 'note' ? item.text : item.tools.map((t) => t.id))),
    ).toEqual(['Сейчас посмотрю задачи.', ['a', 'b'], 'Теперь проверю письма.', ['c']]);
  });

  it('шаг без реплики и реплика без вызовов (шаг с карточкой действия)', () => {
    const items = buildWorkLog([{ step: 2, text: 'Подготовлю задачу.' }], [tool('a', 1)]);
    expect(items.map((item) => item.kind)).toEqual(['tools', 'note']);
  });

  it('ui.open_entity — не строка хода и не действие', () => {
    const tools = [tool('a', 1), tool('nav', 1, 'ui.open_entity')];
    const items = buildWorkLog([], tools);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'tools', tools: [{ id: 'a' }] });
    expect(workLogActionCount(tools)).toBe(1);
    expect(buildWorkLog([], [tool('nav', 1, 'ui.open_entity')])).toEqual([]);
  });

  it('ключи элементов стабильны: дописывание хода не перемонтирует строки', () => {
    const before = buildWorkLog([{ step: 1, text: 'Смотрю.' }], [tool('a', 1)]);
    const after = buildWorkLog([{ step: 1, text: 'Смотрю.' }], [tool('a', 1), tool('b', 2)]);
    expect(after.slice(0, 2).map((item) => item.key)).toEqual(before.map((item) => item.key));
  });
});

describe('formatWorkDuration', () => {
  const units = { seconds: 'с', minutes: 'мин' };
  it('секунды, минуты и ровные минуты', () => {
    expect(formatWorkDuration(8_200, units)).toBe('8 с');
    expect(formatWorkDuration(72_000, units)).toBe('1 мин 12 с');
    expect(formatWorkDuration(120_000, units)).toBe('2 мин');
  });
  it('меньше секунды — «1 с», а не ноль', () => {
    expect(formatWorkDuration(120, units)).toBe('1 с');
    expect(formatWorkDuration(0, units)).toBe('1 с');
  });
});
