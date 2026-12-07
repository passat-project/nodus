import { Injectable } from '@nestjs/common';
import { Permission, type AuthUser, type HomeSummary } from '@nodus/contracts';

import { pickUpcomingBirthdays } from './birthdays.js';
import { HomeRepository } from './home.repository.js';

/**
 * Витрина Главной (#100): один агрегат `/home/summary`. Метрики — только из
 * реальных источников; без права `directory.read` (аудит S1A-10) справочные
 * данные и дни рождения не раскрываются.
 */
@Injectable()
export class HomeService {
  constructor(private readonly repository: HomeRepository) {}

  async getSummary(actor?: Pick<AuthUser, 'permissions'>): Promise<HomeSummary> {
    if (actor && !actor.permissions.includes(Permission.DIRECTORY_READ)) {
      return {
        stats: { employeeCount: 0, projectsDone: 0, dataNodes: 0 },
        birthdays: [],
        labor: { weeks: [], topOvertime: [] },
      };
    }
    const [employeeCount, birthdayUsers] = await Promise.all([
      this.repository.countActiveEmployees(),
      this.repository.findActiveWithBirthDate(),
    ]);
    return {
      stats: { employeeCount, projectsDone: 0, dataNodes: 0 },
      birthdays: pickUpcomingBirthdays(birthdayUsers),
      labor: { weeks: [], topOvertime: [] },
    };
  }
}
