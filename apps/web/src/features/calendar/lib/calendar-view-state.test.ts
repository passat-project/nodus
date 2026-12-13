import { describe, expect, it } from 'vitest';

import { parseResourcesView, resourcesViewSearch } from './calendar-view-state.js';

describe('calendar-view-state — разбор и сериализация URL-параметров', () => {
  const today = '2026-12-15';

  it('возвращает значения по умолчанию при пустом или некорректном search', () => {
    expect(parseResourcesView({}, today)).toEqual({
      scale: 'day',
      anchor: today,
      typeId: null,
      preset: 'all',
    });
    expect(parseResourcesView({ scale: 'bogus', date: '2026-02-31', preset: 'x' }, today)).toEqual({
      scale: 'day',
      anchor: today,
      typeId: null,
      preset: 'all',
    });
  });

  it('сохраняет валидные scale/date/type/preset и очищает дефолты при сериализации', () => {
    const parsed = parseResourcesView(
      { scale: 'list', date: '2026-12-20', type: 'type-1', preset: 'my_trips' },
      today,
    );
    expect(parsed).toEqual({
      scale: 'list',
      anchor: '2026-12-20',
      typeId: 'type-1',
      preset: 'my_trips',
    });

    expect(
      resourcesViewSearch(
        { tab: 'resources' },
        { scale: 'day', anchor: today, typeId: null, preset: 'all' },
        today,
      ),
    ).toEqual({
      tab: 'resources',
      scale: undefined,
      date: undefined,
      type: undefined,
      preset: undefined,
    });
  });
});
