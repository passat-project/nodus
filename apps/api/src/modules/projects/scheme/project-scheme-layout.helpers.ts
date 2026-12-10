import { Injectable } from '@nestjs/common';
import {
  mergeProjectSchemeLayout,
  projectSchemeDocumentSchema,
  projectSchemeOf,
  type AuthUser,
  type ProjectSchemeLayoutPatch,
  type SaveProjectSchemeLayoutResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { ProjectParticipantsRepository } from '../project-participants.repository.js';
import { emitProjectTypeChanged } from '../project-type-events.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectsService } from '../projects.service.js';
import {
  assertLockedProjectVisible,
  assertProjectSchemeEditable,
} from './scheme-instance.helpers.js';

/**
 * Сервис сохранения визуальной раскладки схемы типа проекта и идущего проекта (#1376):
 * выделен отдельно от `ProjectSchemeService` (I5), чтобы не смешивать бизнес-публикацию
 * схемы с лёгким автосохранением координат и геометрии связей.
 */
@Injectable()
export class ProjectSchemeLayoutService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly types: ProjectTypesRepository,
    private readonly eventBus: EventBus,
    private readonly projectsService: ProjectsService,
    private readonly projects: ProjectsRepository,
    private readonly participants: ProjectParticipantsRepository,
  ) {}

  /** Сохранение визуальной раскладки схемы типа проекта без публикации. */
  saveTypeSchemeLayout(
    user: AuthUser,
    typeId: string,
    patch: ProjectSchemeLayoutPatch,
  ): Promise<SaveProjectSchemeLayoutResult> {
    return runSaveTypeSchemeLayout(
      { txRunner: this.txRunner, types: this.types, eventBus: this.eventBus },
      user,
      typeId,
      patch,
    );
  }

  /** Сохранение визуальной раскладки схемы идущего проекта без причины. */
  saveInstanceSchemeLayout(
    user: AuthUser,
    projectId: string,
    patch: ProjectSchemeLayoutPatch,
  ): Promise<SaveProjectSchemeLayoutResult> {
    return runSaveInstanceSchemeLayout(
      {
        txRunner: this.txRunner,
        projectsService: this.projectsService,
        projects: this.projects,
        participants: this.participants,
      },
      user,
      projectId,
      patch,
    );
  }
}

/**
 * Сохранение визуальной раскладки схемы типа проекта (`PUT /projects/types/:id/scheme/layout`, #1376):
 * применяет только визуальные поля существующих элементов под advisory-локом справочника,
 * не изменяет бизнес-структуру, не требует публикации и не создаёт новую версию маршрута.
 */
export async function runSaveTypeSchemeLayout(
  deps: {
    txRunner: TransactionRunner;
    types: ProjectTypesRepository;
    eventBus: EventBus;
  },
  user: AuthUser,
  typeId: string,
  patch: ProjectSchemeLayoutPatch,
): Promise<SaveProjectSchemeLayoutResult> {
  return deps.txRunner.run(async (tx) => {
    await deps.types.lockForms(tx);
    const existing = await deps.types.findById(typeId, tx);
    if (!existing) throw DomainException.notFound('Project type not found');
    // Defense-in-depth: перевалидируем итоговый документ, чтобы layout-патч никогда не записал
    // невалидный schemeJson, который при следующем чтении через `projectSchemeOf` сбросит схему.
    const next = projectSchemeDocumentSchema.parse(
      mergeProjectSchemeLayout(projectSchemeOf(existing.scheme), patch),
    );
    await deps.types.updateSchemeLayout(tx, typeId, next);
    await emitProjectTypeChanged(deps.eventBus, tx, typeId, 'updated', ['scheme'], user.id);
    return { scheme: next };
  });
}

/**
 * Сохранение визуальной раскладки схемы идущего проекта (`PUT /projects/:id/scheme/layout`, #1376):
 * проверяет видимость и право правки схемы (с повторной проверкой под `FOR UPDATE` локом — I8),
 * применяет только визуальные поля без требования причины и без записи `scheme_updated` в историю.
 */
export async function runSaveInstanceSchemeLayout(
  deps: {
    txRunner: TransactionRunner;
    projectsService: ProjectsService;
    projects: ProjectsRepository;
    participants: ProjectParticipantsRepository;
  },
  user: AuthUser,
  projectId: string,
  patch: ProjectSchemeLayoutPatch,
): Promise<SaveProjectSchemeLayoutResult> {
  const visible = await deps.projectsService.assertVisible(user, projectId);
  assertProjectSchemeEditable(user, visible);

  return deps.txRunner.run(async (tx) => {
    const locked = await deps.projects.lockForUpdate(tx, projectId);
    const fresh = locked ? await deps.projects.findById(projectId, tx) : null;
    if (!fresh) throw DomainException.notFound('Project not found');
    await assertLockedProjectVisible(user, fresh, deps.participants, tx);
    assertProjectSchemeEditable(user, fresh);
    // Defense-in-depth: гарантируем валидность итогового документа перед записью в `projects.scheme_json`.
    const next = projectSchemeDocumentSchema.parse(
      mergeProjectSchemeLayout(projectSchemeOf(fresh.schemeJson), patch),
    );
    await deps.projects.update(tx, projectId, {
      schemeJson: next as unknown as Prisma.InputJsonValue,
    });
    return { scheme: next };
  });
}
