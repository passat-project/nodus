import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { meetingSearchPlaceholder } from './meeting-filters.js';

describe('meetingSearchPlaceholder', () => {
  it('на широком экране с правом чтения показывает полную подсказку', () => {
    expect(meetingSearchPlaceholder(true, false)).toBe(ui.calendar.meetings.search);
  });

  it('на узком экране и без права чтения — короткая подсказка, которая не обрезается', () => {
    expect(meetingSearchPlaceholder(true, true)).toBe(ui.calendar.meetings.meetingSearch);
    expect(meetingSearchPlaceholder(false, false)).toBe(ui.calendar.meetings.meetingSearch);
  });
});
