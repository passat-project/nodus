import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { LlmToolCall } from '../providers/llm-provider.port.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import { finalNotes, isNavigationOnlyStep } from './run-notes.js';

/**
 * Реплики хода работы (#1422): текст шага с вызовами — реплика, кроме шага,
 * который только открывает карточку; в сообщение попадают реплики, сказанные
 * ДО шага-ответа.
 */

function definition(id: string): AssistantToolDefinition {
  return { id, kind: 'read', title: id, input: z.object({}).loose() } as never;
}

function call(name: string, args: unknown = {}): LlmToolCall {
  return {
    id: `call_${name}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

const catalog = [definition('tasks.list'), definition('ui.open_entity')];
const fixed = new Set(['tasks.list', 'ui.open_entity', 'tools.call']);
const none = new Set<string>();

describe('isNavigationOnlyStep', () => {
  it('только ui.open_entity — навигация: текст шага остаётся ответом', () => {
    expect(isNavigationOnlyStep([call('ui.open_entity')], catalog, fixed, none)).toBe(true);
    // Обёртка tools.call разворачивается в целевой инструмент.
    expect(
      isNavigationOnlyStep(
        [call('tools.call', { toolId: 'ui.open_entity', arguments: {} })],
        catalog,
        fixed,
        none,
      ),
    ).toBe(true);
  });

  it('есть настоящий вызов — это работа: текст шага уходит в ход', () => {
    expect(isNavigationOnlyStep([call('tasks.list')], catalog, fixed, none)).toBe(false);
    expect(
      isNavigationOnlyStep([call('ui.open_entity'), call('tasks.list')], catalog, fixed, none),
    ).toBe(false);
    // Неизвестный инструмент — ошибка диспетчеризации, но не навигация.
    expect(isNavigationOnlyStep([call('nope.tool')], catalog, fixed, none)).toBe(false);
  });
});

describe('finalNotes', () => {
  const notes = [
    { step: 1, text: 'Сейчас посмотрю задачи.' },
    { step: 2, text: 'Вот развёрнутый ответ по задачам…' },
    { step: 3, text: 'Запомнил.' },
  ];

  it('ответ — последний шаг: все реплики остаются в ходе работы', () => {
    expect(finalNotes(notes, 4)).toEqual(notes);
  });

  it('ответом стал текст раннего шага: он сам и фразы после него — не реплики', () => {
    expect(finalNotes(notes, 2)).toEqual([notes[0]]);
    expect(finalNotes(notes, 1)).toEqual([]);
  });
});
