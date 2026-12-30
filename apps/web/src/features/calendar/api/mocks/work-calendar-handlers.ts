import {
  ErrorCode,
  putWorkCalendarYearBodySchema,
  sortWorkCalendarDays,
  workCalendarQuerySchema,
  workCalendarYearParamSchema,
  type WorkCalendarDay,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';
import { ZodError } from 'zod';

import {
  getMockWorkCalendarYearDays,
  replaceMockWorkCalendarYear,
  resetMockWorkCalendar,
} from '../../../../shared/mocks/data/work-calendar.js';
import { currentActor } from './resources-handlers.js';

export { resetMockWorkCalendar };

const BASE_PATH = '/api/v1/calendar/work-calendar';

/** MSW-хэндлеры производственного календаря компании (#2061). */
export const workCalendarHandlers = [
  http.get(BASE_PATH, ({ request }) => {
    try {
      const params = Object.fromEntries(new URL(request.url).searchParams);
      const parsed = workCalendarQuerySchema.parse(params);
      if (parsed.from && parsed.to) {
        const startYear = Number(parsed.from.slice(0, 4));
        const endYear = Number(parsed.to.slice(0, 4));
        const collected: WorkCalendarDay[] = [];
        for (let y = startYear; y <= endYear; y += 1) {
          for (const d of getMockWorkCalendarYearDays(y)) {
            if (d.date >= parsed.from && d.date <= parsed.to) collected.push(d);
          }
        }
        return HttpResponse.json({ days: sortWorkCalendarDays(collected) });
      }
      const year = parsed.year ?? new Date().getFullYear();
      return HttpResponse.json({ days: getMockWorkCalendarYearDays(year) });
    } catch (error) {
      if (error instanceof ZodError) {
        return HttpResponse.json(
          {
            code: ErrorCode.VALIDATION_FAILED,
            message: 'Некорректные параметры календаря',
            traceId: 'msw-work-calendar',
            details: error.issues,
          },
          { status: 400 },
        );
      }
      throw error;
    }
  }),

  http.put(`${BASE_PATH}/:year`, async ({ request, params }) => {
    const actor = currentActor();
    if (!actor.canManageAll) {
      return HttpResponse.json(
        {
          code: ErrorCode.FORBIDDEN,
          message: 'Недостаточно прав для редактирования производственного календаря',
          traceId: 'msw-work-calendar',
        },
        { status: 403 },
      );
    }
    try {
      const { year } = workCalendarYearParamSchema.parse({ year: params.year });
      const rawBody = await request.json();
      const { days } = putWorkCalendarYearBodySchema.parse(rawBody);
      const prefix = `${year}-`;
      const badDate = days.find((d) => !d.date.startsWith(prefix));
      if (badDate) {
        return HttpResponse.json(
          {
            code: ErrorCode.VALIDATION_FAILED,
            message: `Дата ${badDate.date} не относится к ${year} году`,
            traceId: 'msw-work-calendar',
          },
          { status: 400 },
        );
      }
      return HttpResponse.json({ days: replaceMockWorkCalendarYear(year, days) });
    } catch (error) {
      if (error instanceof ZodError) {
        return HttpResponse.json(
          {
            code: ErrorCode.VALIDATION_FAILED,
            message: 'Проверьте список дат производственного календаря',
            traceId: 'msw-work-calendar',
            details: error.issues,
          },
          { status: 400 },
        );
      }
      throw error;
    }
  }),
];
