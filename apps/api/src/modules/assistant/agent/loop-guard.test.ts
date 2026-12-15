import { describe, expect, it } from 'vitest';

import type { LlmMessage } from '../providers/llm-provider.port.js';
import { asToolData } from '../tools/tool-data.js';
import { CLEARED_MARKER } from './context-budget.js';
import { RunLoopGuard, canonicalJson, isTruncatedResult } from './loop-guard.js';

/**
 * Тесты детектора зацикливания (#1562): канонический ключ, пропуск
 * повторного чтения с подсказкой по обрезке/cursor, сброс при очистке
 * контекста и остановка при застревании.
 */

describe('canonicalJson и маркеры обрезки', () => {
  it('сортирует ключи объекта независимо от порядка и отбрасывает undefined', () => {
    expect(canonicalJson({ b: 2, a: 1, empty: undefined })).toBe('{"a":1,"b":2}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe('{"a":1,"b":2}');
    expect(canonicalJson({ nested: { z: 'x', a: [2, { d: 1, c: 0 }] } })).toBe(
      '{"nested":{"a":[2,{"c":0,"d":1}],"z":"x"}}',
    );
  });

  it('распознаёт обрезанный или постраничный результат', () => {
    expect(isTruncatedResult('Задачи: 25\n1. №1\n… ещё 5')).toBe(true);
    expect(isTruncatedResult('Письма: 20\n… есть следующая страница; cursor: c2')).toBe(true);
    expect(isTruncatedResult('Текст… [сокращено по лимиту]')).toBe(true);
    expect(isTruncatedResult('Задачи: 1\n1. №1')).toBe(false);
  });
});

describe('RunLoopGuard', () => {
  it('фиксирует успешное чтение, пропускает повтор и подсказывает про cursor/фильтры при обрезке', () => {
    const guard = new RunLoopGuard();
    const messages: LlmMessage[] = [];

    const first = guard.checkDuplicateRead('tasks.list', { scope: 'mine', limit: 20 }, messages);
    expect(first.duplicate).toBe(false);

    guard.recordOutcome('tasks.list', { scope: 'mine', limit: 20 }, 'call_1', 1, {
      ok: true,
      text: 'Задачи: 25\n1. №1\n… ещё 5',
    });
    messages.push({
      role: 'tool',
      tool_call_id: 'call_1',
      content: asToolData('tasks.list', 'Задачи: 25\n1. №1\n… ещё 5'),
    });

    const dup = guard.checkDuplicateRead('tasks.list', { limit: 20, scope: 'mine' }, messages);
    expect(dup.duplicate).toBe(true);
    if (dup.duplicate) {
      expect(dup.repeatCount).toBe(1);
      expect(dup.hint).toContain('шаге 1');
      expect(dup.hint).toContain('cursor');
      expect(dup.hint).toContain('фильтры');
    }
  });

  it('разрешает перечитать инструмент, если старый ответ уже очищен сжатием контекста', () => {
    const guard = new RunLoopGuard();
    const messages: LlmMessage[] = [
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: asToolData('tasks.list', 'Задачи: 1\n1. №1'),
      },
    ];
    guard.recordOutcome('tasks.list', { scope: 'mine' }, 'call_1', 1, {
      ok: true,
      text: 'Задачи: 1\n1. №1',
    });

    // Имитируем clearOldToolResults.
    messages[0] = {
      role: 'tool',
      tool_call_id: 'call_1',
      content: asToolData('tasks.list', `${CLEARED_MARKER} (старый шаг прогона).`),
    };

    const recheck = guard.checkDuplicateRead('tasks.list', { scope: 'mine' }, messages);
    expect(recheck.duplicate).toBe(false);
  });

  it('останавливает цикл при двух шагах без прогресса или упорном повторе одного вызова', () => {
    const guard = new RunLoopGuard();

    expect(guard.recordStep({ totalCalls: 1, progressedCalls: 1, maxDuplicateRepeat: 0 })).toBe(
      false,
    );
    // Первый шаг-дубль — ещё даём модели шанс исправиться.
    expect(guard.recordStep({ totalCalls: 1, progressedCalls: 0, maxDuplicateRepeat: 1 })).toBe(
      false,
    );
    // Второй шаг подряд без прогресса — стоп.
    expect(guard.recordStep({ totalCalls: 1, progressedCalls: 0, maxDuplicateRepeat: 2 })).toBe(
      true,
    );
  });

  it('считает прогрессом только первую ошибку валидации с теми же аргументами', () => {
    const guard = new RunLoopGuard();
    expect(
      guard.recordOutcome('tasks.get', { id: 'bad' }, 'c1', 1, {
        ok: false,
        text: 'Ошибка',
        errorCode: 'VALIDATION_FAILED',
      }).progressed,
    ).toBe(true);
    expect(
      guard.recordOutcome('tasks.get', { id: 'bad' }, 'c2', 2, {
        ok: false,
        text: 'Ошибка',
        errorCode: 'VALIDATION_FAILED',
      }).progressed,
    ).toBe(false);
  });
});
