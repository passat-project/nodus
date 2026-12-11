import { describe, expect, it, vi } from 'vitest';

import {
  classifyRumRating,
  describeRumTarget,
  normalizeRumRoute,
  RumMetricBuffer,
} from './rum-reporter.js';

describe('rum-reporter', () => {
  it('нормализует маршруты: вырезает query/hash, UUID и длинные числовые ID', () => {
    expect(
      normalizeRumRoute('/tasks/550e8400-e29b-41d4-a716-446655440000?cards=letter:123#top'),
    ).toBe('/tasks/:id');
    expect(normalizeRumRoute('/projects/123456/structure')).toBe('/projects/:id/structure');
    expect(normalizeRumRoute('/')).toBe('/');
  });

  it('корректно классифицирует оценки INP, LCP и LOAF', () => {
    expect(classifyRumRating('INP', 180)).toBe('good');
    expect(classifyRumRating('INP', 250)).toBe('needs-improvement');
    expect(classifyRumRating('INP', 620)).toBe('poor');
    expect(classifyRumRating('LCP', 2800)).toBe('needs-improvement');
    expect(classifyRumRating('LOAF', 350)).toBe('poor');
  });

  it('безопасно описывает DOM-элемент без пользовательского текста', () => {
    const btn = {
      tagName: 'BUTTON',
      id: '',
      textContent: 'Секретное название договора',
      getAttribute: (name: string) => (name === 'data-rum' ? 'task-save' : null),
    } as unknown as EventTarget;
    expect(describeRumTarget(btn)).toBe('button.task-save');

    const input = {
      tagName: 'INPUT',
      id: 'search_input',
      getAttribute: () => null,
    } as unknown as EventTarget;
    expect(describeRumTarget(input)).toBe('input#search_input');
  });

  it('буферизует и отправляет метрики только при наличии токена', () => {
    const send = vi.fn();
    const anonBuffer = new RumMetricBuffer({ getAccessToken: () => null, send });
    anonBuffer.push({ name: 'INP', value: 260, rating: 'needs-improvement', route: '/chat' });
    anonBuffer.flush();
    expect(send).not.toHaveBeenCalled();

    const authBuffer = new RumMetricBuffer({ getAccessToken: () => 'jwt-token', send });
    authBuffer.push({ name: 'INP', value: 260, rating: 'needs-improvement', route: '/chat' });
    authBuffer.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      [{ name: 'INP', value: 260, rating: 'needs-improvement', route: '/chat' }],
      'jwt-token',
    );
  });
});
