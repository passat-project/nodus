import { describe, expect, it } from 'vitest';
import type { MeetingItem } from '@nodus/contracts';

import { meetingDates, groupByDay, slotAt, shiftMeetingPeriod } from './meeting-calendar.js';
import {
  allDayRange,
  availabilityRequest,
  meetingDraft,
  moveStart,
  pickerDate,
  pickerIso,
} from './meeting-draft.js';
import { proposedInterval, selectedSlots, timeBlocks, workdaysInterval } from './meeting-layout.js';

const day = '2028-02-29';
const slot = (minute: number, length: number): MeetingItem => ({
  opaqueBusy: true,
  ...slotAt(day, minute, length),
});

describe('Сетка встреч по времени Минска', () => {
  it('цепочка пересечений занимает две дорожки, стык после неё — всю ширину', () => {
    const blocks = timeBlocks(day, [slot(600, 60), slot(570, 60), slot(660, 30), slot(540, 60)]);
    expect(blocks.map((b) => [b.from, b.column, b.columns])).toEqual([
      [540, 0, 2],
      [570, 1, 2],
      [600, 0, 2],
      [660, 0, 1],
    ]);
  });

  it('делит переход через полночь, но не добавляет лишний день для конца ровно в 00:00', () => {
    const dates = [day, '2028-03-01'];
    const days = groupByDay(
      dates,
      [slot(1380, 60), slot(1410, 60)],
      [{ id: 't', number: 41, title: 'Срок в 00:00', deadline: '2028-02-29T21:00:00Z' }],
    );
    expect(days.map((d) => [d.events.length, d.deadlines.length])).toEqual([
      [2, 0],
      [1, 1],
    ]);
    expect(timeBlocks(dates[1]!, days[1]!.events)).toMatchObject([{ from: 0, to: 30 }]);
    expect(allDayRange(slot(1380, 60))).toEqual(slotAt(day, 0, 1440));
  });

  it('стрелки двигают по одному дню, неделе или месяцу; сетка полного месяца начинается с понедельника', () => {
    expect(shiftMeetingPeriod('day', day, 1)).toBe('2028-03-01');
    expect(shiftMeetingPeriod('week', day, -1)).toBe('2028-02-22');
    expect(shiftMeetingPeriod('month', day, -1)).toBe('2028-01-01');
    expect(shiftMeetingPeriod('list', day, 1)).toBe('2028-03-30');
    const { dates, range } = meetingDates('month', day);
    expect(dates).toHaveLength(35);
    expect(range).toEqual({ from: '2028-01-30T21:00:00.000Z', to: '2028-03-05T21:00:00.000Z' });
  });

  it('протяжка, перенос с округлением и нижняя граница растяжения', () => {
    const period = slotAt(day, 600);
    expect(selectedSlots(day, 600, 630)).toEqual(slotAt(day, 600, 60));
    expect(selectedSlots(day, 630, 600)).toEqual(slotAt(day, 600, 60));
    expect(selectedSlots(day, 1410, 1410)).toEqual(slotAt(day, 1410, 30));
    expect(proposedInterval({ mode: 'move', period }, 1, 13)).toEqual(slotAt('2028-03-01', 615));
    expect(proposedInterval({ mode: 'resize', period }, 0, -120)).toEqual(slotAt(day, 600, 15));
    expect(moveStart(period, slotAt(day, 720).startsAt)).toEqual(slotAt(day, 720));
    expect(pickerIso(pickerDate(period.startsAt))).toBe(period.startsAt);
    const body = meetingDraft(period);
    expect(availabilityRequest(body)).toMatchObject({ ...period, userIds: [], resources: [] });
    expect(availabilityRequest({ ...body, attendeeIds: ['guest'] })).toMatchObject({
      ...period,
      userIds: ['guest'],
    });
    expect(
      availabilityRequest({ ...body, attendeeIds: ['guest'], ...slotAt(day, 600, 20 * 1440) }),
    ).toBeNull();
  });

  it('протяжка по дням месяца даёт рабочие часы первой и последней даты в любом направлении', () => {
    const trip = { startsAt: '2028-02-28T06:00:00.000Z', endsAt: '2028-03-02T15:00:00.000Z' };
    expect(workdaysInterval('2028-02-28', '2028-03-02')).toEqual(trip);
    expect(workdaysInterval('2028-03-02', '2028-02-28')).toEqual(trip);
    expect(workdaysInterval(day, day)).toEqual({
      startsAt: '2028-02-29T06:00:00.000Z',
      endsAt: '2028-02-29T15:00:00.000Z',
    });
  });
});
