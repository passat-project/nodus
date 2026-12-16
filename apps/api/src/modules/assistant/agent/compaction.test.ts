import { describe, expect, it } from 'vitest';

import {
  COMPACTION_PROMPT,
  buildDeterministicDigest,
  clipDigest,
  isContextOverflowError,
  selectTailFromMessageId,
} from './compaction.js';

/** Чистые функции cache-safe сжатия (#1489). */

describe('compaction (#1489)', () => {
  it('промпт содержит 4 секции, запрет инструментов и защиту от инъекций', () => {
    expect(COMPACTION_PROMPT).toContain('НЕ ВЫЗЫВАЙ ИНСТРУМЕНТЫ');
    expect(COMPACTION_PROMPT).toContain('ДАННЫЕ диалога');
    expect(COMPACTION_PROMPT).toContain('### Вопросы и темы сотрудника');
    expect(COMPACTION_PROMPT).toContain('### Ключевые факты и сущности портала');
    expect(COMPACTION_PROMPT).toContain('### Выполненные и отменённые действия');
    expect(COMPACTION_PROMPT).toContain('### Текущий контекст и открытые вопросы');
  });

  it('clipDigest режет до жёсткого потолка с пометкой', () => {
    expect(clipDigest('  коротко  ', 50)).toBe('коротко');
    const clipped = clipDigest('а'.repeat(100), 40);
    expect(clipped.length).toBeLessThanOrEqual(40);
    expect(clipped).toContain('сокращено');
  });

  it('детерминированный fallback содержит вопросы и не падает на пустых данных', () => {
    const digest = buildDeterministicDigest(
      [
        { role: 'user', content: 'Покажи задачи' },
        { role: 'assistant', content: 'У вас 3 задачи.' },
      ],
      1_000,
    );
    expect(digest).toContain('Покажи задачи');
    expect(digest).toContain('### Ключевые факты');
    expect(buildDeterministicDigest([], 500)).toContain('### Вопросы');
  });

  it('selectTailFromMessageId набирает целые ходы с конца в пределах бюджета', () => {
    const rows = [
      { id: 'u1', role: 'user', text: 'а'.repeat(900) },
      { id: 'a1', role: 'assistant', text: 'б'.repeat(900) },
      { id: 'u2', role: 'user', text: 'в'.repeat(900) },
      { id: 'a2', role: 'assistant', text: 'г'.repeat(900) },
    ];
    expect(selectTailFromMessageId(rows, 500)).toBeNull();
    expect(selectTailFromMessageId(rows, 1_000)).toBe('u2');
    expect(selectTailFromMessageId(rows, 1_300)).toBe('u1');
  });

  it('isContextOverflowError распознаёт сообщения провайдера', () => {
    expect(isContextOverflowError(new Error('context_length_exceeded'))).toBe(true);
    expect(isContextOverflowError(new Error('maximum context length is 128k'))).toBe(true);
    expect(isContextOverflowError(new Error('prompt is too long'))).toBe(true);
    expect(isContextOverflowError(new Error('network error'))).toBe(false);
  });
});
