import { describe, expect, it } from 'vitest';

import { ALL_TOOLS } from '../tools/catalog.js';
import { normalizeCallToolArgs } from '../tools/tool-args-coercion.js';
import { CALL_TOOL_ID, SEARCH_TOOL_ID, initialActiveToolIds } from './run-routing.js';
import { dispatchModelToolCall } from './tool-call-dispatch.js';

const TASK_ID = '6b1e2a3c-4d5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('normalizeCallToolArgs (#1386, схемо-ориентированная коэрсия)', () => {
  const logTime = ALL_TOOLS.find((tool) => tool.id === 'tasks.log_time')!;

  it('разбирает JSON-строку arguments и приводит строковые числа к number по JSON Schema', () => {
    const normalized = normalizeCallToolArgs(
      JSON.stringify({ taskId: TASK_ID, minutes: '120', date: '2026-12-10', comment: 'Смета' }),
      logTime,
    );
    expect(normalized).toEqual({
      ok: true,
      args: { taskId: TASK_ID, minutes: 120, date: '2026-12-10', comment: 'Смета' },
    });
    expect(logTime.input.safeParse(normalized.ok ? normalized.args : null).success).toBe(true);
  });

  it('отклоняет не-объект (массив, null, битый JSON) с понятным сообщением', () => {
    expect(normalizeCallToolArgs('not-json', logTime).ok).toBe(false);
    expect(normalizeCallToolArgs([1, 2], logTime).ok).toBe(false);
    expect(normalizeCallToolArgs(null, logTime).ok).toBe(false);
  });
});

describe('dispatchModelToolCall (#1386, tools.call и защита конвейера)', () => {
  const fixedIds = initialActiveToolIds(ALL_TOOLS);

  it('разворачивает tools.call для write-инструмента в kind=write с валидными данными', () => {
    const result = dispatchModelToolCall(
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: CALL_TOOL_ID,
          arguments: JSON.stringify({
            toolId: 'tasks.log_time',
            arguments: { taskId: TASK_ID, minutes: '90', date: '2026-12-10' },
          }),
        },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(result.targetToolId).toBe('tasks.log_time');
      expect(result.tool.id).toBe('tasks.log_time');
      expect(result.input).toMatchObject({ taskId: TASK_ID, minutes: 90, date: '2026-12-10' });
    }
  });

  it('возвращает ошибку валидации вместе со схемой аргументов при невалидном входе', () => {
    const result = dispatchModelToolCall(
      {
        id: 'call_2',
        type: 'function',
        function: {
          name: CALL_TOOL_ID,
          arguments: JSON.stringify({
            toolId: 'tasks.log_time',
            arguments: { taskId: 'not-a-uuid', minutes: -5 },
          }),
        },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.errorCode).toBe('VALIDATION_FAILED');
      expect(result.message).toContain('Схема:');
      expect(result.message).toContain('"taskId"');
    }
  });

  it('блокирует рекурсию (tools.call / tools.search) и инструменты вне прав пользователя', () => {
    const recursive = dispatchModelToolCall(
      {
        id: 'call_3',
        type: 'function',
        function: {
          name: CALL_TOOL_ID,
          arguments: JSON.stringify({ toolId: SEARCH_TOOL_ID, arguments: { query: 'test' } }),
        },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(recursive.kind).toBe('error');
    if (recursive.kind === 'error') {
      expect(recursive.errorCode).toBe('ASSISTANT_TOOL_INVALID');
    }

    // Пользователь без прав на tasks.create (отсутствует в отфильтрованном каталоге).
    const limitedCatalog = ALL_TOOLS.filter((tool) => tool.id !== 'tasks.create');
    const forbidden = dispatchModelToolCall(
      {
        id: 'call_4',
        type: 'function',
        function: {
          name: CALL_TOOL_ID,
          arguments: JSON.stringify({ toolId: 'tasks.create', arguments: { title: 'Test' } }),
        },
      },
      limitedCatalog,
      fixedIds,
      new Set(),
    );
    expect(forbidden.kind).toBe('error');
    if (forbidden.kind === 'error') {
      expect(forbidden.errorCode).toBe('ASSISTANT_TOOL_UNKNOWN');
    }
  });

  it('разрешает прямой вызов инструмента из discoveredIds (устойчивость к DeepSeek) и блокирует ненайденный', () => {
    const blocked = dispatchModelToolCall(
      {
        id: 'call_5',
        type: 'function',
        function: { name: 'tasks.history', arguments: JSON.stringify({ id: TASK_ID }) },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(blocked.kind).toBe('error');

    const allowed = dispatchModelToolCall(
      {
        id: 'call_6',
        type: 'function',
        function: { name: 'tasks.history', arguments: JSON.stringify({ id: TASK_ID }) },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(['tasks.history']),
    );
    expect(allowed.kind).toBe('read');
    if (allowed.kind === 'read') {
      expect(allowed.targetToolId).toBe('tasks.history');
    }
  });

  it('отбрасывает опасные ключи __proto__/constructor/prototype при нормализации аргументов tools.call', () => {
    const rawJson =
      '{"toolId":"tasks.log_time","arguments":"{\\"__proto__\\":{\\"polluted\\":true},\\"constructor\\":\\"bad\\",\\"taskId\\":\\"' +
      TASK_ID +
      '\\",\\"minutes\\":\\"60\\",\\"date\\":\\"2026-12-10\\"}"}';
    const result = dispatchModelToolCall(
      {
        id: 'call_proto',
        type: 'function',
        function: { name: CALL_TOOL_ID, arguments: rawJson },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(['tasks.log_time']),
    );
    expect(result.kind).toBe('write');
    if (result.kind === 'write') {
      expect(Object.getPrototypeOf(result.input)).toBe(Object.prototype);
      expect((result.input as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.hasOwn(result.input as object, 'constructor')).toBe(false);
    }
  });

  it('отклоняет toolId длиннее 120 символов и гарантирует plain object rawInput на ветках ошибок', () => {
    const overlong = dispatchModelToolCall(
      {
        id: 'call_long',
        type: 'function',
        function: {
          name: CALL_TOOL_ID,
          arguments: JSON.stringify({ toolId: 'x'.repeat(121), arguments: 'not-an-object' }),
        },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(overlong.kind).toBe('error');
    if (overlong.kind === 'error') {
      expect(overlong.targetToolId).toBe(CALL_TOOL_ID);
      expect(overlong.errorCode).toBe('VALIDATION_FAILED');
      expect(overlong.rawInput).toEqual({});
    }

    const unknownWithArrayArgs = dispatchModelToolCall(
      {
        id: 'call_arr',
        type: 'function',
        function: {
          name: CALL_TOOL_ID,
          arguments: JSON.stringify({ toolId: 'missing.tool', arguments: [1, 2, 3] }),
        },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(unknownWithArrayArgs.kind).toBe('error');
    if (unknownWithArrayArgs.kind === 'error') {
      expect(unknownWithArrayArgs.rawInput).toEqual({});
    }
  });

  it('при прямом вызове применяет коэрсию и отдаёт схему при ошибке валидации (#1562)', () => {
    const coerced = dispatchModelToolCall(
      {
        id: 'call_direct_coerce',
        type: 'function',
        function: { name: 'tasks.list', arguments: JSON.stringify({ scope: 'mine', limit: '5' }) },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(coerced.kind).toBe('read');
    if (coerced.kind === 'read') {
      expect(coerced.input).toMatchObject({ scope: 'mine', limit: 5 });
    }

    const invalid = dispatchModelToolCall(
      {
        id: 'call_direct_invalid',
        type: 'function',
        function: { name: 'tasks.get', arguments: JSON.stringify({ id: 'not-a-uuid' }) },
      },
      ALL_TOOLS,
      fixedIds,
      new Set(),
    );
    expect(invalid.kind).toBe('error');
    if (invalid.kind === 'error') {
      expect(invalid.errorCode).toBe('VALIDATION_FAILED');
      expect(invalid.message).toContain('Схема:');
    }
  });
});
