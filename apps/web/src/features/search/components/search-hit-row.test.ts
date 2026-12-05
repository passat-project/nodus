import { describe, expect, it } from 'vitest';
import type { SearchHit } from '@nodus/contracts';

import {
  formatMatchSourceLabel,
  isConfidentTopHit,
  relevanceToneClass,
} from './search-hit-badges.js';
import {
  searchHitDate,
  searchHitMeta,
  searchHitPrimary,
  searchHitSnippet,
} from './search-hit-row.js';
import { buildAssistantPromptFromHit } from './search-preview-pane.js';

const base = {
  id: '11111111-1111-4111-8111-111111111111',
  score: 0.9,
  match: 'exact' as const,
  reasons: ['title'] as SearchHit['reasons'],
  sourceCreatedAt: '2026-11-10T09:00:00.000Z',
};

const task: SearchHit = {
  ...base,
  type: 'task',
  title: 'Согласовать смету',
  snippet: 'Согласовать смету',
  meta: {
    number: 101,
    projectId: '22222222-2222-4222-8222-222222222222',
    projectName: 'Альфа',
    deadline: null,
  },
};

const employee: SearchHit = {
  ...base,
  type: 'employee',
  title: 'Иванов Иван',
  snippet: 'Иванов',
  meta: { positionName: 'Инженер', departmentName: 'ПТО', email: 'ivanov@example.com' },
};

describe('строка выдачи и метки релевантности (#952, #1253)', () => {
  it('сниппет-дубль названия не показывается: второй слой — контекст', () => {
    expect(searchHitSnippet(task)).toBeNull();
    expect(searchHitMeta(task)).toBe('ПП-101 · Альфа');
  });

  it('сниппет из текста показывается вместо контекста', () => {
    const hit: SearchHit = { ...task, snippet: 'окно со \u0001сметой\u0002 на раздел' };
    expect(searchHitSnippet(hit)).not.toBeNull();
  });

  it('первая строка сообщения — контекст беседы, а не текст', () => {
    const message: SearchHit = {
      ...base,
      type: 'message',
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Привет',
      snippet: 'Привет',
      meta: {
        conversationId: '44444444-4444-4444-8444-444444444444',
        conversationType: 'task',
        conversationLabel: 'чат задачи ПП-101',
        taskNumber: 101,
        regNumber: null,
        messageId: '55555555-5555-4555-8555-555555555555',
        seq: 12,
        threadRootId: null,
        authorId: '66666666-6666-4666-8666-666666666666',
        authorName: 'Петров',
        createdAt: '2026-11-11T10:00:00.000Z',
      },
    };
    expect(searchHitPrimary(message)).toBe('чат задачи ПП-101');
    expect(searchHitMeta(message)).toBe('Петров');
  });

  it('дата стоит справа первой строки; у сотрудника даты нет', () => {
    expect(searchHitDate(task)).not.toBeNull();
    expect(searchHitDate(employee)).toBeNull();
  });

  it('formatMatchSourceLabel строит читаемые пометки для PDF/скана, скриншота, голосового и главы БЗ', () => {
    expect(
      formatMatchSourceLabel({ ...task, matchSource: 'attachment_pdf', matchMeta: { page: 14 } }),
    ).toBe('стр. 14 · скан');
    expect(formatMatchSourceLabel({ ...task, matchSource: 'attachment_pdf' })).toBe('PDF');
    expect(formatMatchSourceLabel({ ...task, matchSource: 'attachment_image' })).toBe('скриншот');
    expect(formatMatchSourceLabel({ ...task, matchSource: 'voice' })).toBe('голосовое');
    expect(
      formatMatchSourceLabel({
        ...task,
        matchSource: 'kb_section',
        matchMeta: { headingSlug: 'evak', headingTitle: 'Эвакуация' },
      }),
    ).toBe('глава БЗ · Эвакуация');
    expect(formatMatchSourceLabel({ ...task, matchSource: 'title' })).toBeNull();
  });

  it('relevanceToneClass и isConfidentTopHit соответствуют порогам #1253', () => {
    expect(relevanceToneClass(0.95)).toContain('text-success');
    expect(relevanceToneClass(0.72)).toContain('text-primary');
    expect(relevanceToneClass(0.45)).toContain('text-muted-foreground');

    expect(
      isConfidentTopHit(
        [
          { ...task, relevanceScore: 0.92 },
          { ...employee, relevanceScore: 0.78 },
        ],
        'semantic',
      ),
    ).toBe(true);
    expect(
      isConfidentTopHit(
        [
          { ...task, relevanceScore: 0.65 },
          { ...employee, relevanceScore: 0.64 },
        ],
        'semantic',
      ),
    ).toBe(false);
    expect(isConfidentTopHit([task], 'instant')).toBe(true);
  });

  it('buildAssistantPromptFromHit очищает маркеры сниппета и собирает контекст вопроса', () => {
    const prompt = buildAssistantPromptFromHit('смета', {
      ...task,
      snippet: 'Проверить \u0001смету\u0002 раздела КЖ',
    });
    expect(prompt).toContain('«смета»');
    expect(prompt).toContain('«Согласовать смету»');
    expect(prompt).toContain('Проверить смету раздела КЖ');
    expect(prompt).not.toContain('\u0001');
  });
});
