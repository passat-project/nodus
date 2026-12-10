import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  normalizeTypeConfig,
  Permission,
  type AuthUser,
  type CreateSavedViewBody,
  type ListEntity,
  type SavedView,
  type UpdateSavedViewBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { REGISTRY_READER, type RegistryReader } from '../registries/ports/registry-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../workflows/ports/process-catalog-reader.port.js';
import { savedViewDto, resolveLevel, SavedViewsRepository } from './saved-views.repository.js';

/** Чем является пользователь для рамки проекта. */
type FrameRole = 'management' | 'member' | 'visible' | 'hidden';

/**
 * Сохранённые настройки списков (#435): три уровня (личная / общая проектная
 * / список типа по умолчанию) и три рамки (журнал / проект / тип). Рамка
 * «снять нельзя»: она — место хранения настройки, при применении фильтр
 * рамки НЕ снимается (GET /tasks?projectId= у вкладки проекта).
 *
 * Права: проектную общую создаёт и правит руководство проекта
 * (руководитель/помощник или project.manage); личную — участник рамки
 * (в журнале — любой); список типа по умолчанию — настройщик процессов
 * (workflow.manage). Секретный проект не-участнику — 404 без оракула.
 * Настройка — не сущность данных: событий нет (I13, потребителей нет),
 * мутации — в аудит; удаление физическое.
 */
@Injectable()
export class SavedViewsService {
  constructor(
    private readonly repo: SavedViewsRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Optional() @Inject(REGISTRY_READER) private readonly registries?: RegistryReader,
  ) {}

  async create(user: AuthUser, body: CreateSavedViewBody): Promise<SavedView> {
    const level = resolveLevel(body);
    // Явный level обязан соответствовать рамке: журнал — личная, тип —
    // type_default, проект — личная или общая (контракт #435).
    if (body.level !== undefined && body.level !== level) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'View level does not match its scope',
        { scope: body.scope.kind, level: body.level },
        422,
      );
    }
    await this.assertCanWrite(user, body, level);
    const row = await this.repo.create(body, level, user.id);
    return savedViewDto(row);
  }

  /** Настройки рамки: журнал (личные), проект (общие + личные + списки типов,
   * создаваемых в проекте), тип (каталог настройщика), реестр (личные),
   * каталог (`catalog` — видимые типовые списки + личные журнальные для пикеров вкладок #637). */
  async list(
    user: AuthUser,
    frame:
      | { kind: 'journal'; entity?: ListEntity }
      | { kind: 'project'; projectId: string; entity?: ListEntity }
      | { kind: 'type'; typeId: string }
      | { kind: 'registry'; registryId: string }
      | { kind: 'catalog'; entity?: ListEntity },
  ): Promise<SavedView[]> {
    if (frame.kind === 'catalog') {
      return this.listCatalog(user, frame.entity);
    }
    if (frame.kind === 'journal') {
      return (await this.repo.personalOf(user.id, frame.entity)).map(savedViewDto);
    }
    if (frame.kind === 'type') {
      this.assertWorkflowManage(user);
      return (await this.repo.typeDefaults([frame.typeId])).map(savedViewDto);
    }
    if (frame.kind === 'registry') {
      if (!this.registries || !(await this.registries.canViewRegistry(frame.registryId, user))) {
        throw DomainException.notFound('Registry not found');
      }
      return (await this.repo.personalInRegistry(user.id, frame.registryId)).map(savedViewDto);
    }
    const role = await this.frameRole(user, frame.projectId);
    if (role === 'hidden') throw DomainException.notFound('Project not found');
    const [shared, personal, typeDefaults] = await Promise.all([
      this.repo.projectOf(frame.projectId),
      this.repo.personalInProject(user.id, frame.projectId),
      this.creatableTypeDefaults(frame.projectId, user.id),
    ]);
    const all = [...shared, ...personal, ...typeDefaults].filter(
      (row) => !frame.entity || row.entity === frame.entity,
    );
    // Стабильный порядок: общие → списки типов → личные (вкладки проекта).
    const rank = (row: (typeof all)[number]) =>
      row.level === 'project' ? 0 : row.level === 'type_default' ? 1 : 2;
    return all
      .sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime())
      .map(savedViewDto);
  }

  async update(user: AuthUser, id: string, patch: UpdateSavedViewBody): Promise<SavedView> {
    const row = await this.rowForWrite(user, id);
    return savedViewDto(await this.repo.update(row.id, row, patch));
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.rowForWrite(user, id);
    await this.repo.remove(row.id);
  }

  /** Чтение одного сохранённого списка по id (вкладки карточки #637): чужой/скрытый — 404 без оракула. */
  async getById(user: AuthUser, id: string): Promise<SavedView> {
    const row = await this.repo.findById(id);
    if (!row || !(await this.canViewRow(user, row))) {
      throw DomainException.notFound('Saved view not found');
    }
    return savedViewDto(row);
  }

  /** Проверка видимости сохранённого списка по id для серверной фильтрации `defaultTabs` (#637). */
  async canViewById(
    actor: { id: string; permissions: readonly string[] },
    id: string,
  ): Promise<boolean> {
    const row = await this.repo.findById(id);
    if (!row) return false;
    return this.canViewRow(actor, row);
  }

  /** Каталог доступных списков для пикера вкладок (#637): видимые `type_default` + личные журнальные. */
  private async listCatalog(user: AuthUser, entity?: ListEntity): Promise<SavedView[]> {
    const [personal, candidates] = await Promise.all([
      this.repo.personalOf(user.id, entity),
      this.repo.allTypeDefaults(),
    ]);
    const isAdmin = user.permissions.includes(Permission.WORKFLOW_MANAGE);
    const visibleTypeDefaults: typeof candidates = [];
    for (const row of candidates) {
      if (entity && row.entity !== entity) continue;
      if (row.entity === 'registry_row' || row.typeId === null) continue;
      const type = await this.catalog.typeById(row.typeId);
      if (type) {
        if (type.archivedAt) continue;
        if (
          !isAdmin &&
          (!this.catalog.isTypeVisibleFor ||
            !(await this.catalog.isTypeVisibleFor(type.id, user.id)))
        ) {
          continue;
        }
      } else if (
        !this.projects?.isProjectTypeActive ||
        !(await this.projects.isProjectTypeActive(row.typeId))
      ) {
        continue;
      }
      visibleTypeDefaults.push(row);
    }
    const personalFiltered = personal.filter((row) => row.entity !== 'registry_row');
    return [...visibleTypeDefaults, ...personalFiltered].map(savedViewDto);
  }

  /** Единая проверка видимости строки `saved_views` без оракула (I8, fail-closed, #637). */
  private async canViewRow(
    actor: { id: string; permissions: readonly string[] },
    row: NonNullable<Awaited<ReturnType<SavedViewsRepository['findById']>>>,
  ): Promise<boolean> {
    if (row.level === 'personal') {
      if (row.ownerId !== actor.id) return false;
      if (row.scopeKind === 'journal') return true;
      if (row.scopeKind === 'project') {
        return row.projectId ? (await this.frameRole(actor, row.projectId)) !== 'hidden' : false;
      }
      if (row.scopeKind === 'registry') {
        return Boolean(
          row.registryId &&
          this.registries &&
          (await this.registries.canViewRegistry(row.registryId, actor)),
        );
      }
      return false;
    }
    if (row.level === 'project') {
      if (!row.projectId) return false;
      return (await this.frameRole(actor, row.projectId)) !== 'hidden';
    }
    if (row.level === 'type_default') {
      if (!row.typeId) return false;
      const type = await this.catalog.typeById(row.typeId);
      if (type) {
        if (type.archivedAt) return false;
        if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) return true;
        if (!this.catalog.isTypeVisibleFor) return false;
        return this.catalog.isTypeVisibleFor(type.id, actor.id);
      }
      // Список по умолчанию типа проекта (например «Сметы» #638, «Пульс» #469):
      // доступен, если тип проекта активен; сами строки фильтруются по правам на проект/задачи/папки.
      return Boolean(await this.projects.isProjectTypeActive?.(row.typeId));
    }
    return false;
  }

  private async assertCanWrite(
    user: AuthUser,
    body: CreateSavedViewBody,
    level: ReturnType<typeof resolveLevel>,
  ): Promise<void> {
    if (body.scope.kind === 'journal') return; // личная в журнале — любой
    if (body.scope.kind === 'registry') {
      if (
        !this.registries ||
        !(await this.registries.canViewRegistry(body.scope.registryId, user))
      ) {
        throw DomainException.notFound('Registry not found');
      }
      return;
    }
    if (body.scope.kind === 'type_default') {
      this.assertWorkflowManage(user);
      return;
    }
    const role = await this.frameRole(user, body.scope.projectId);
    if (role === 'hidden') throw DomainException.notFound('Project not found');
    // Личную в проекте — участник рамки; общую — только руководство.
    const need: FrameRole[] = level === 'project' ? ['management'] : ['management', 'member'];
    if (!need.includes(role)) {
      throw DomainException.forbidden('Only project management can manage shared views');
    }
  }

  /** Строка настройки + право на неё: чужая личная — 404 (без оракула),
   * проектная без руководства — 403, типа — workflow.manage. */
  private async rowForWrite(user: AuthUser, id: string) {
    const row = await this.repo.findById(id);
    if (!row) throw DomainException.notFound('Saved view not found');
    if (row.level === 'personal') {
      if (row.ownerId !== user.id) throw DomainException.notFound('Saved view not found');
      return row;
    }
    if (row.level === 'type_default') {
      this.assertWorkflowManage(user);
      return row;
    }
    const role = await this.frameRole(user, row.projectId!);
    if (role === 'hidden') throw DomainException.notFound('Saved view not found');
    if (role !== 'management') {
      throw DomainException.forbidden('Only project management can manage shared views');
    }
    return row;
  }

  /** Роль пользователя в рамке проекта: сначала проверяем видимость проекта
   * (Т1: `project.manage` без `project.view_secret` не пробивает секретный проект),
   * затем — роль руководства/участника/наблюдателя. */
  private async frameRole(
    user: { id: string; permissions: readonly string[] },
    projectId: string,
  ): Promise<FrameRole> {
    const [roles, scope] = await Promise.all([
      this.projects.rolesIn(user.id, [projectId]),
      this.projects.freshViewScopeFor({ id: user.id, permissions: user.permissions }),
    ]);
    if (!scope.visibleProjectIds.includes(projectId)) return 'hidden';
    const mine = roles[projectId] ?? [];
    if (
      mine.some((role) => role === 'manager' || role === 'assistant') ||
      user.permissions.includes(Permission.PROJECT_MANAGE)
    ) {
      return 'management';
    }
    return mine.length > 0 ? 'member' : 'visible';
  }

  private assertWorkflowManage(user: AuthUser): void {
    if (!user.permissions.includes(Permission.WORKFLOW_MANAGE)) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Workflow management permission required');
    }
  }

  /** Списки типов по умолчанию, чьи типы создаются в проекте (#665
   * «где создаётся»): настройка появляется готовой вкладкой там, где тип
   * живёт; `withoutProject` и исключённые типы проектов — не подходят. */
  private async creatableTypeDefaults(projectId: string, userId: string) {
    const candidates = await this.repo.allTypeDefaults();
    const projectType = await this.projects.projectTypeOf(projectId);
    const allowed: typeof candidates = [];
    for (const row of candidates) {
      if (row.typeId === null) continue;
      const type = await this.catalog.typeById(row.typeId);
      if (!type || type.archivedAt) continue;
      if (
        this.catalog.isTypeVisibleFor &&
        !(await this.catalog.isTypeVisibleFor(type.id, userId))
      ) {
        continue;
      }
      const creation = normalizeTypeConfig(type.config).creation;
      if (creation.withoutProject) continue;
      if (projectType && creation.excludedProjectTypeIds.includes(projectType.id)) continue;
      allowed.push(row);
    }
    return allowed;
  }
}
