import { Injectable } from '@nestjs/common';
import {
  COUNTER_THRESHOLDS,
  Permission,
  staleThresholdCutoff,
  type AuthUser,
  type ProjectCounters,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectHoldersRepository } from './project-holders.repository.js';

/**
 * Единый источник счётчиков и отметки просмотра раздела «Проекты» (#1416):
 * - `GET /api/v1/projects/counters` — 4-уровневый счётчик на левой рейке;
 * - `POST /api/v1/projects/:id/view` — гасит серую точку автосмены стадии.
 */
@Injectable()
export class ProjectCountersService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly holdersRepo: ProjectHoldersRepository,
  ) {}

  /** Возвращает счётчики раздела «Проекты» для текущего пользователя. */
  async counters(user: AuthUser): Promise<ProjectCounters> {
    const myProjectIds = await this.projects.participantProjectIds(user.id);
    const seeAll = user.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    const staleCutoff = staleThresholdCutoff(
      new Date(),
      COUNTER_THRESHOLDS.PROJECT_MANUAL_STEP_STALE_HOURS,
    );
    return this.holdersRepo.countSummary(user.id, myProjectIds, seeAll, staleCutoff);
  }

  /** Отмечает проект просмотренным после проверки видимости (секретные без доступа — 404). */
  async markViewed(user: AuthUser, projectId: string): Promise<void> {
    const project = await this.projects.findById(projectId);
    if (!project) throw DomainException.notFound('Project not found');
    const seeAll = user.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    if (project.visibility === 'secret' && !seeAll) {
      const myProjectIds = await this.projects.participantProjectIds(user.id);
      if (!myProjectIds.includes(projectId)) {
        throw DomainException.notFound('Project not found');
      }
    }
    await this.holdersRepo.markViewed(projectId, user.id);
  }
}
