import { Injectable } from '@nestjs/common';
import { Permission, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectPinsRepository } from './project-pins.repository.js';

/**
 * Сервис персонального закрепления проектов вверху журнала.
 * Закрепление не меняет сам проект и не пишется в его историю, но
 * обязательно проверяет видимость проекта (секретный без доступа → 404, I8).
 */
@Injectable()
export class ProjectPinsService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly participantsRepo: ProjectParticipantsRepository,
    private readonly pinsRepo: ProjectPinsRepository,
  ) {}

  /** Закрепляет видимый проект вверху журнала для текущего пользователя. */
  async pin(user: AuthUser, projectId: string): Promise<void> {
    await this.assertVisible(user, projectId);
    await this.pinsRepo.pin(projectId, user.id);
  }

  /** Снимает личное закрепление видимого проекта у текущего пользователя. */
  async unpin(user: AuthUser, projectId: string): Promise<void> {
    await this.assertVisible(user, projectId);
    await this.pinsRepo.unpin(projectId, user.id);
  }

  /** Узкая проверка существования и видимости проекта без оракула для секретных (I8). */
  private async assertVisible(user: AuthUser, projectId: string): Promise<void> {
    const project = await this.projects.findVisibilityById(projectId);
    if (!project) throw DomainException.notFound('Project not found');
    if (AiPrivacyContext.shouldExcludeConfidential() && project.visibility !== 'open') {
      throw DomainException.notFound('Project not found');
    }
    const seeAll = user.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    if (project.visibility === 'secret' && !seeAll) {
      const isParticipant = await this.participantsRepo.hasRow(projectId, user.id);
      if (!isParticipant) {
        throw DomainException.notFound('Project not found');
      }
    }
  }
}
