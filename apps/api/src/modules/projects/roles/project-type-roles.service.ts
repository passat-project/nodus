import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  formSlots,
  Permission,
  PROJECT_ROLE_LIMITS,
  PROJECT_TYPE_LIMITS,
  projectSchemeOf,
  projectTypeFormSchema,
  type AuthUser,
  type CreateProjectTypeRoleBody,
  type ProjectRoleSource,
  type ProjectTypeRole,
  type UpdateProjectTypeRoleBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../../core/ports/org-structure.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { emitProjectTypeChanged } from '../project-type-events.js';
import { ProjectTypesRepository } from '../project-types.repository.js';
import { ProjectsRepository } from '../projects.repository.js';

/** Сводка использования роли типа проекта в схемах (защита удаления, #38 п.20). */
export interface ProjectTypeRoleUsage {
  roleId: string;
  fieldId: string;
  projectTypes: { id: string; name: string }[];
  projects: { id: string; name: string }[];
}

/**
 * Сервис управления именованными ролями типа проекта (#38 п.13, ADR-0065 п.10):
 * роль = атрибут проекта типа «Сотрудник» (`FieldDefinition.type === 'user'`),
 * привязанный к типу проекта + живой источник по умолчанию (не копируется в проект).
 */
@Injectable()
export class ProjectTypeRolesService {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly types: ProjectTypesRepository,
    private readonly projects: ProjectsRepository,
    private readonly eventBus: EventBus,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(ORG_STRUCTURE_READER) private readonly org: OrgStructureReader,
  ) {}

  /** Список ролей типа проекта. */
  async list(typeId: string): Promise<ProjectTypeRole[]> {
    const type = await this.types.findById(typeId);
    if (!type) throw DomainException.notFound('Project type not found');
    return type.roles ?? [];
  }

  /** Создать роль типа проекта: создаёт или привязывает атрибут `user` и сохраняет роль. */
  async create(
    typeId: string,
    dto: CreateProjectTypeRoleBody,
    actorId: string,
  ): Promise<ProjectTypeRole> {
    await this.assertSourceValid(dto.source);
    return this.txRunner.run(async (tx) => {
      await this.customFields.lockRegistry(tx);
      await this.types.lockForms(tx);
      const type = await this.types.findById(typeId, tx);
      if (!type) throw DomainException.notFound('Project type not found');
      const currentRoles = type.roles ?? [];
      if (currentRoles.length >= PROJECT_ROLE_LIMITS.maxPerType) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Project type roles limit reached', {
          typeId,
          limit: PROJECT_ROLE_LIMITS.maxPerType,
        });
      }

      const fieldId = await this.resolveOrCreateUserField(tx, typeId, dto, actorId);
      if (currentRoles.some((r) => r.fieldId === fieldId)) {
        throw DomainException.conflict('Role for this custom field already exists in project type');
      }

      // В качестве `id` роли используем `fieldId` (UUID): совпадает с системным посевом
      // и совместим с UUID-колонкой `audit_logs.entity_id` в `AuditInterceptor`.
      const role: ProjectTypeRole = {
        id: fieldId,
        fieldId,
        name: dto.name,
        source: dto.source,
        showInForm: dto.showInForm,
      };
      const nextRoles = [...currentRoles, role];
      const nextForm = dto.showInForm
        ? appendRoleSlotIfMissing(type.form, fieldId, typeId)
        : type.form;
      await this.types.update(tx, typeId, {
        roles: nextRoles,
        ...(nextForm !== type.form ? { form: nextForm } : {}),
      });
      await emitProjectTypeChanged(
        this.eventBus,
        tx,
        typeId,
        'updated',
        nextForm !== type.form ? ['roles', 'form'] : ['roles'],
        actorId,
      );
      return role;
    });
  }

  /** Обновить название, живой источник или показ в форме роли типа проекта. */
  async update(
    typeId: string,
    roleId: string,
    dto: UpdateProjectTypeRoleBody,
    actorId: string,
  ): Promise<ProjectTypeRole> {
    if (dto.source) await this.assertSourceValid(dto.source);
    return this.txRunner.run(async (tx) => {
      await this.customFields.lockRegistry(tx);
      await this.types.lockForms(tx);
      const type = await this.types.findById(typeId, tx);
      if (!type) throw DomainException.notFound('Project type not found');
      const currentRoles = type.roles ?? [];
      const idx = currentRoles.findIndex((r) => r.id === roleId);
      if (idx < 0) throw DomainException.notFound('Project type role not found');
      const prev = currentRoles[idx]!;
      const updatedRole: ProjectTypeRole = {
        ...prev,
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.source !== undefined ? { source: dto.source } : {}),
        ...(dto.showInForm !== undefined ? { showInForm: dto.showInForm } : {}),
      };
      const nextRoles = currentRoles.map((r, i) => (i === idx ? updatedRole : r));
      const nextForm =
        dto.showInForm === true
          ? appendRoleSlotIfMissing(type.form, prev.fieldId, typeId)
          : dto.showInForm === false
            ? removeRoleSlot(type.form, prev.fieldId)
            : type.form;
      await this.types.update(tx, typeId, {
        roles: nextRoles,
        ...(nextForm !== type.form ? { form: nextForm } : {}),
      });
      await emitProjectTypeChanged(
        this.eventBus,
        tx,
        typeId,
        'updated',
        nextForm !== type.form ? ['roles', 'form'] : ['roles'],
        actorId,
      );
      return updatedRole;
    });
  }

  /** Удалить роль из списка ролей типа (сам атрибут в реестре остаётся). */
  async remove(typeId: string, roleId: string, actorId: string): Promise<void> {
    await this.txRunner.run(async (tx) => {
      await this.types.lockForms(tx);
      const type = await this.types.findById(typeId, tx);
      if (!type) throw DomainException.notFound('Project type not found');
      const currentRoles = type.roles ?? [];
      const exists = currentRoles.some((r) => r.id === roleId);
      if (!exists) throw DomainException.notFound('Project type role not found');
      const nextRoles = currentRoles.filter((r) => r.id !== roleId);
      await this.types.update(tx, typeId, { roles: nextRoles });
      await emitProjectTypeChanged(this.eventBus, tx, typeId, 'updated', ['roles'], actorId);
    });
  }

  /** Какие схемы типов проектов и видимых идущих проектов ссылаются на эту роль (#38 п.20). */
  async usage(typeId: string, roleId: string, actor: AuthUser): Promise<ProjectTypeRoleUsage> {
    const type = await this.types.findById(typeId);
    if (!type) throw DomainException.notFound('Project type not found');
    const role = (type.roles ?? []).find((r) => r.id === roleId);
    if (!role) throw DomainException.notFound('Project type role not found');

    const allTypes = await this.types.list(false);
    const usedInTypes = allTypes
      .filter((t) => schemeReferencesRoleField(projectSchemeOf(t.scheme), role.fieldId))
      .map((t) => ({ id: t.id, name: t.name }));

    const seeSecret = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET);
    const [projectRows, memberProjectIds] = await Promise.all([
      this.types.listActiveProjectSchemes([typeId]),
      seeSecret ? Promise.resolve([]) : this.projects.participantProjectIds(actor.id),
    ]);
    const memberSet = new Set(memberProjectIds);
    const usedInProjects: { id: string; name: string }[] = [];
    for (const proj of projectRows) {
      // Не раскрываем названия чужих секретных проектов без `project.view_secret` (I8).
      if (proj.visibility === 'secret' && !seeSecret && !memberSet.has(proj.id)) continue;
      if (schemeReferencesRoleField(projectSchemeOf(proj.schemeJson), role.fieldId)) {
        usedInProjects.push({ id: proj.id, name: proj.name });
      }
    }
    usedInProjects.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return {
      roleId: role.id,
      fieldId: role.fieldId,
      projectTypes: usedInTypes,
      projects: usedInProjects,
    };
  }

  /** Проверяет существующее пользовательское поле `user` или создаёт новое поле-роль для типа проекта. */
  private async resolveOrCreateUserField(
    tx: TransactionClient,
    typeId: string,
    dto: CreateProjectTypeRoleBody,
    actorId: string,
  ): Promise<string> {
    if (dto.fieldId) {
      const all = await this.customFields.definitions({}, tx);
      const found = all.find((d) => d.id === dto.fieldId);
      if (!found || found.type !== 'user' || found.isCompany) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Role field must be an existing user custom field',
          { fieldId: dto.fieldId },
        );
      }
      await this.customFields.ensureBindings?.(
        { kind: 'project_type', id: typeId },
        [found.id],
        tx,
      );
      return found.id;
    }
    if (!this.customFields.createUserFieldForPlace) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Cannot create role custom field');
    }
    const created = await this.customFields.createUserFieldForPlace(
      { name: dto.name, target: { kind: 'project_type', id: typeId }, actorId },
      tx,
    );
    return created.id;
  }

  /** Валидирует источник роли по умолчанию (активность сотрудника или подразделения). */
  private async assertSourceValid(source: ProjectRoleSource): Promise<void> {
    if (source.kind === 'none') return;
    if (source.kind === 'user') {
      const active = await this.profiles.filterActiveUserIds([source.userId]);
      if (active.length === 0) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Role source user is not active', {
          userId: source.userId,
        });
      }
      return;
    }
    const refs = await this.org.departmentRefs([source.departmentId]);
    if (!refs.some((r) => r.id === source.departmentId && r.isActive)) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Role source department is not active',
        { departmentId: source.departmentId },
      );
    }
  }
}

/** Проверяет, ссылается ли документ схемы на именованную роль `fieldId`. */
export function schemeReferencesRoleField(
  scheme: { cards: readonly { assignee: { kind: string; fieldId?: string } }[] },
  fieldId: string,
): boolean {
  return scheme.cards.some(
    (card) => card.assignee.kind === 'project_type_role' && card.assignee.fieldId === fieldId,
  );
}

/**
 * Добавляет слот атрибута роли в форму типа, если его там ещё нет.
 * Перед записью проверяет лимит `PROJECT_TYPE_LIMITS.fields` (30) и валидность
 * итоговой схемы формы, чтобы добавление 31-й роли с `showInForm: true` не
 * записывало невалидную форму в БД и не сбрасывало обязательные поля (#1918).
 */
function appendRoleSlotIfMissing<T extends { fields: unknown[] }>(
  form: T,
  fieldId: string,
  typeId: string,
): T {
  const slots = formSlots(form as never);
  if (slots.some((slot) => slot.fieldId === fieldId)) return form;
  if (slots.length >= PROJECT_TYPE_LIMITS.fields) {
    throw new DomainException(
      ErrorCode.PROJECT_TYPE_FORM_INVALID,
      'Project type form fields limit reached',
      { typeId, limit: PROJECT_TYPE_LIMITS.fields, reason: 'fields_limit_reached' },
    );
  }
  const nextForm = {
    ...form,
    fields: [...form.fields, { fieldId, state: 'optional' }],
  };
  if (!projectTypeFormSchema.safeParse(nextForm).success) {
    throw new DomainException(
      ErrorCode.PROJECT_TYPE_FORM_INVALID,
      'Project type form exceeds schema limits',
      { typeId, limit: PROJECT_TYPE_LIMITS.fields, reason: 'form_schema_invalid' },
    );
  }
  return nextForm;
}

/** Убирает слот атрибута роли из формы типа. */
function removeRoleSlot<T extends { fields: unknown[] }>(form: T, fieldId: string): T {
  const next = form.fields.filter(
    (entry) =>
      !(
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { fieldId?: string }).fieldId === fieldId
      ),
  );
  if (next.length === form.fields.length) return form;
  return { ...form, fields: next };
}
