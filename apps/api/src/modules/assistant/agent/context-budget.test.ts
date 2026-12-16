import { describe, expect, it } from 'vitest';

import type { LlmMessage } from '../providers/llm-provider.port.js';
import {
  CLEARED_MARKER,
  clearOldToolResults,
  compactionThresholdTokens,
  emergencyClearThresholdTokens,
  estimateMessagesTokens,
  estimateTokens,
  keepTailBudget,
  resolveContextWindow,
  shouldCompact,
} from './context-budget.js';

/** Тесты динамического бюджета контекста (#1489). */

describe('context-budget (#1489)', () => {
  it('порог сжатия: 100k на больших окнах и безопасный остаток на малых', () => {
    expect(compactionThresholdTokens(200_000)).toBe(100_000);
    expect(compactionThresholdTokens(128_000)).toBe(100_000);
    expect(compactionThresholdTokens(64_000)).toBe(48_000);
    expect(compactionThresholdTokens(32_000)).toBe(24_000);
    expect(keepTailBudget(100_000)).toBe(12_000);
    expect(keepTailBudget(24_000)).toBe(4_800);
  });

  it('окно модели: contextWindow модели → env → консервативный дефолт', () => {
    expect(resolveContextWindow(256_000, { ASSISTANT_CONTEXT_WINDOW_TOKENS: '64000' })).toBe(
      256_000,
    );
    expect(resolveContextWindow(undefined, { ASSISTANT_CONTEXT_WINDOW_TOKENS: '64000' })).toBe(
      64_000,
    );
    expect(resolveContextWindow(undefined, {})).toBe(128_000);
  });

  it('shouldCompact сравнивает заполнение с динамическим порогом', () => {
    expect(shouldCompact(99_999, 128_000, {})).toBe(false);
    expect(shouldCompact(100_000, 128_000, {})).toBe(true);
    expect(shouldCompact(47_999, 64_000, {})).toBe(false);
    expect(shouldCompact(48_000, 64_000, {})).toBe(true);
    expect(shouldCompact(null, 128_000, {})).toBe(false);
  });

  it('оценка токенов и аварийный порог края окна', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('абвгд')).toBe(2);
    const messages: LlmMessage[] = [
      { role: 'user', content: 'вопрос' },
      { role: 'assistant', content: null, tool_calls: [] },
    ];
    expect(estimateMessagesTokens(messages)).toBeGreaterThan(0);
    expect(emergencyClearThresholdTokens(128_000)).toBe(128_000 - Math.floor(24_000 * 0.6));
  });

  it('clearOldToolResults чистит пачкой до последних 3 и не трогает tools.search', () => {
    const messages: LlmMessage[] = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'tasks.list', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'старый результат' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c2', type: 'function', function: { name: 'tools.search', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c2', content: 'схемы инструментов' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c3', type: 'function', function: { name: 'tasks.list', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c3', content: 'результат 3' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c4', type: 'function', function: { name: 'tasks.list', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c4', content: 'результат 4' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'c5', type: 'function', function: { name: 'tasks.list', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c5', content: 'результат 5' },
    ];
    expect(clearOldToolResults(messages)).toBeGreaterThanOrEqual(1);
    expect(messages[1]).toMatchObject({
      role: 'tool',
      content: expect.stringContaining(CLEARED_MARKER),
    });
    expect(messages[3]).toMatchObject({ role: 'tool', content: 'схемы инструментов' });
    expect(messages.at(-1)).toMatchObject({ role: 'tool', content: 'результат 5' });
  });

  it('clearOldToolResults не трогает <=3 результатов', () => {
    const messages: LlmMessage[] = [
      { role: 'tool', tool_call_id: 'a', content: 'a' },
      { role: 'tool', tool_call_id: 'b', content: 'b' },
      { role: 'tool', tool_call_id: 'c', content: 'c' },
    ];
    expect(clearOldToolResults(messages)).toBe(0);
  });
});
