import { describe, expect, it } from 'vitest';

import { rumBatchSchema, rumMetricSchema } from './rum.schema.js';

describe('rumMetricSchema / rumBatchSchema', () => {
  it('принимает корректный пакет метрик без PII', () => {
    const parsed = rumBatchSchema.parse({
      metrics: [
        {
          name: 'INP',
          value: 245.5,
          rating: 'needs-improvement',
          route: '/tasks/:id',
          target: 'button#save',
        },
        { name: 'LCP', value: 3100, rating: 'needs-improvement', route: '/chat' },
        { name: 'LOAF', value: 180, rating: 'poor', route: '/projects/:id/structure' },
      ],
    });
    expect(parsed.metrics).toHaveLength(3);
  });

  it('отклоняет маршрут с query string или пробелами (защита от утечки поиска/токенов)', () => {
    expect(() =>
      rumMetricSchema.parse({
        name: 'INP',
        value: 300,
        rating: 'poor',
        route: '/search?q=секрет',
      }),
    ).toThrow();
  });

  it('отклоняет пустой батч и батч > 20 записей', () => {
    expect(() => rumBatchSchema.parse({ metrics: [] })).toThrow();
    const tooMany = Array.from({ length: 21 }, () => ({
      name: 'INP' as const,
      value: 250,
      rating: 'needs-improvement' as const,
      route: '/tasks',
    }));
    expect(() => rumBatchSchema.parse({ metrics: tooMany })).toThrow();
  });
});
