// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SearchHit } from '@nodus/contracts';

import { SearchHitContent } from './search-hit-row.js';

afterEach(cleanup);

/**
 * Рендер-тест `SearchHitContent` (#1264):
 * - в обычной строке компактные метаданные показываются рядом со сниппетом;
 * - при пустых сниппете и метаданных строка не схлопывается (показывает тип источника в слоте `h-[18px]`).
 */
describe('SearchHitContent — метаданные и стабильная высота строки (#1264)', () => {
  it('показывает и метаданные, и сниппет в обычной строке', () => {
    const taskHit: SearchHit = {
      id: '11111111-1111-4111-8111-111111111111',
      type: 'task',
      title: 'Согласовать смету',
      snippet: 'окно со \u0001сметой\u0002 на раздел',
      score: 0.9,
      match: 'exact',
      reasons: ['body'],
      sourceCreatedAt: '2026-11-10T09:00:00.000Z',
      meta: { number: 101, projectId: null, projectName: 'Альфа', deadline: null },
    };
    render(<SearchHitContent hit={taskHit} />);
    expect(screen.getByText('ПП-101 · Альфа')).toBeTruthy();
    expect(screen.getByText('сметой')).toBeTruthy();
  });

  it('не схлопывает вторую строку при пустых сниппете и метаданных', () => {
    const emptyProject: SearchHit = {
      id: '22222222-2222-4222-8222-222222222222',
      type: 'project',
      title: 'Новый объект',
      snippet: 'Новый объект',
      score: 0.8,
      match: 'exact',
      reasons: ['title'],
      sourceCreatedAt: '2026-11-10T09:00:00.000Z',
      meta: { code: null, status: 'active' },
    };
    const { container } = render(<SearchHitContent hit={emptyProject} />);
    expect(screen.getByText('Проекты')).toBeTruthy();
    expect(container.querySelector('.h-\\[18px\\]')).not.toBeNull();
  });
});
