import {
  allowedKindIdsFromTree,
  checkFolderTree,
  ErrorCode,
  Permission,
  projectSchemeOf,
  type ProjectType,
  type ProjectTypeCreateBody,
  type ProjectTypeForm,
  type ProjectTypeUpdateBody,
  formSlots,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import { assertDefaultTabsForHost } from '../../core/lists/card-default-tabs.helper.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { DictionaryReader } from '../dictionaries/ports/dictionary-reader.port.js';
import type { RegistryReader } from '../registries/ports/registry-reader.port.js';
import type { ProjectWorkflowBridge } from '../workflows/ports/project-workflow-bridge.port.js';
import { assertNodeKindRegistriesAllowed } from './folder-action-config.validator.js';
import type { ProjectActor } from './ports/project-reader.port.js';
import type { NodeKindsRepository } from './project-node-kinds.repository.js';
import { emitProjectTypeChanged, emitProjectTypeCopied } from './project-type-events.js';
import type { ProjectTypesRepository } from './project-types.repository.js';
import { assertNoRestrictedAutoMilestonesAdded } from './scheme/scheme-instance.helpers.js';
import { remapProjectSchemeIds } from './scheme/scheme-remap.js';
import { validateProjectSchemeOrThrow } from './scheme/scheme-validation.helpers.js';
import type { ProcessCatalogReader } from '../workflows/ports/process-catalog-reader.port.js';

/** Слоты формы типа — существующие атрибуты записей (Р10 #631): глобальные
 *  переменные привязок не имеют. Ошибка — 422 PROJECT_TYPE_FORM_INVALID. */
export async function assertProjectTypeForm(
  registry: CustomFieldRegistry,
  tx: TransactionClient,
  form: ProjectTypeForm,
): Promise<void> {
  const definitions = await registry.definitions({}, tx);
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const issues: { fieldId: string; reason: 'unknown_field' | 'not_bindable' }[] = [];
  for (const slot of formSlots(form)) {
    const definition = byId.get(slot.fieldId);
    if (!definition) issues.push({ fieldId: slot.fieldId, reason: 'unknown_field' });
    else if (definition.isCompany) {
      issues.push({ fieldId: slot.fieldId, reason: 'not_bindable' });
    }
  }
  if (issues.length > 0) {
    throw new DomainException(ErrorCode.PROJECT_TYPE_FORM_INVALID, 'Project type form is invalid', {
      fieldIds: issues,
      reason: issues[0]!.reason,
    });
  }
}

/** Слот И ЕСТЬ привязка (Р3/Р10): запись формы типа синхронизирует
 *  `field_bindings` — добавленный слот привязывает, снятый снимает.
 *  Привязки без слотов (посев системных полей, диалог атрибута) живут:
 *  удаляются только id, реально убранные из формы (#646). */
export function syncProjectTypeForm(
  registry: CustomFieldRegistry,
  tx: TransactionClient,
  id: string,
  form: ProjectTypeForm,
  previousFieldIds: readonly string[] = [],
): Promise<void> {
  const next = formSlots(form).map((slot) => slot.fieldId);
  const removed = previousFieldIds.filter((fieldId) => !next.includes(fieldId));
  return registry.syncPlaceBindings({ kind: 'project_type', id }, next, removed, tx);
}

/** Создание типа проекта (Р10): имя уникально, форма валидна и становится
 *  привязками, каталожное событие — в той же транзакции. С `base.kind='copy'`
 *  (#857) форма и допустимые виды папок — глубокая копия живой основы:
 *  слоты — те же атрибуты, привязки копии создаёт `syncProjectTypeForm`. */
export async function createProjectType(
  deps: {
    types: ProjectTypesRepository;
    registry: CustomFieldRegistry;
    eventBus: EventBus;
    workflowBridge: ProjectWorkflowBridge;
    registries?: RegistryReader;
    catalog?: ProcessCatalogReader;
  },
  tx: TransactionClient,
  dto: ProjectTypeCreateBody,
  actor: string | ProjectActor,
): Promise<ProjectType> {
  const actorId = typeof actor === 'string' ? actor : actor.id;
  const actorObj = typeof actor === 'string' ? undefined : actor;
  // Порядок локов: реестр атрибутов → справочник типов (#646). Иначе
  // определение, удалённое между проверкой формы и записью привязок, даёт
  // FK-ошибку (P2003 → 400) вместо 422/404.
  await deps.registry.lockRegistry(tx);
  await deps.types.lockForms(tx);
  if (await deps.types.nameTaken(dto.name, undefined, tx)) {
    throw DomainException.conflict('Project type name is already taken');
  }
  // Основа — только живой тип, как у типов процессов: архивный вне
  // употребления, его сначала восстанавливают (404, без спецкода).
  const source =
    dto.base?.kind === 'copy' ? await liveBaseOf(deps.types, tx, dto.base.typeId) : null;
  const form = dto.form ?? (source ? structuredClone(source.form) : undefined);
  if (form !== undefined) await assertProjectTypeForm(deps.registry, tx, form);
  if (source && actorObj) {
    // Защита от наследования `defaultFormula` с `registry_lookup` в закрытый реестр.
    await assertNodeKindRegistriesAllowed(
      deps.registries,
      tx,
      { customFields: deps.registry, sourceBindingPlaceId: source.id },
      actorObj,
    );
    // Защита от обхода матрицы доступа типов задач и ограниченных авто-вех через копирование типа (#38 security).
    const srcScheme = projectSchemeOf(source.scheme);
    if (!actorObj.permissions.includes(Permission.WORKFLOW_MANAGE)) {
      for (const card of srcScheme.cards) {
        if (!deps.catalog?.canUseTaskTypeInScheme) {
          throw DomainException.forbidden(
            'Task type access checker unavailable for project scheme',
          );
        }
        const ok = await deps.catalog.canUseTaskTypeInScheme(
          card.typeId,
          actorObj,
          card.createdBy === 'scheme',
        );
        if (!ok) throw DomainException.forbidden('Task type is not accessible for project scheme');
      }
      if (
        srcScheme.milestones.some((m) => m.autoApply) &&
        deps.workflowBridge.getProjectInstanceWorkflow
      ) {
        const srcWf = await deps.workflowBridge.getProjectInstanceWorkflow(
          source.workflowId,
          false,
          tx,
        );
        if (srcWf) {
          assertNoRestrictedAutoMilestonesAdded({
            user: actorObj,
            previousScheme: { areas: [], cards: [], edges: [], milestones: [] },
            nextScheme: srcScheme,
            transitions: srcWf.document.transitions,
          });
        }
      }
    }
  }
  // Маршрут типа проекта (#856): при копировании наследуется целиком (стадии,
  // кнопки, действия, раскладка, правила); при простом создании — «Действует → Завершён».
  const copied = source
    ? await deps.workflowBridge.copyProjectWorkflow(tx, source.workflowId, dto.name, actorObj)
    : null;
  const { workflowId } =
    copied ?? (await deps.workflowBridge.createSimpleProjectWorkflow(tx, dto.name));
  const copiedScheme =
    source && copied
      ? remapProjectSchemeIds(
          projectSchemeOf(source.scheme),
          copied.stageIdMap,
          copied.transitionIdMap,
          copied.actionIdMap,
        )
      : source
        ? structuredClone(projectSchemeOf(source.scheme))
        : undefined;
  const input = {
    name: dto.name,
    workflowId,
    ...(dto.icon !== undefined ? { icon: dto.icon } : {}),
    ...(dto.color !== undefined ? { color: dto.color } : {}),
    ...(form !== undefined ? { form } : {}),
    ...(source
      ? {
          kindIds: source.kindIds === null ? null : [...source.kindIds],
          folderTree: source.folderTree ? structuredClone(source.folderTree) : null,
          roles: structuredClone(source.roles ?? []),
          scheme: copiedScheme,
          defaultTabs: structuredClone(source.defaultTabs ?? []),
        }
      : {}),
  };
  const created = await deps.types.create(tx, input);
  if (source) {
    // Копируем формулы привязок (`defaultFormula`) и автонумерацию (`numberOnCreate`) основы.
    await deps.registry.copyPlaceBindings?.(
      { kind: 'project_type', id: source.id },
      { kind: 'project_type', id: created.id },
      tx,
    );
  }
  if (form !== undefined) {
    await syncProjectTypeForm(deps.registry, tx, created.id, form);
  }
  await emitProjectTypeChanged(
    deps.eventBus,
    tx,
    created.id,
    'created',
    Object.keys(input),
    actorId,
    source?.id,
  );
  if (source) {
    await emitProjectTypeCopied(deps.eventBus, tx, created.id, source.id, actorId);
  }
  return created;
}

/** Основа копии (#857): живой тип; отсутствующий или архивный — 404
 *  (зеркало `copyBase` типов процессов). */
async function liveBaseOf(
  types: ProjectTypesRepository,
  tx: TransactionClient,
  typeId: string,
): Promise<ProjectType> {
  const base = await types.findById(typeId, tx);
  if (!base || base.archivedAt) throw DomainException.notFound('Base project type not found');
  return base;
}

/** Правка типа проекта: имя, форма (слоты → привязки), допустимые виды.
 *  Снятые слоты снимают только свои привязки (#646). */
export async function updateProjectType(
  deps: {
    types: ProjectTypesRepository;
    nodeKinds: NodeKindsRepository;
    registry: CustomFieldRegistry;
    eventBus: EventBus;
    workflowBridge?: ProjectWorkflowBridge;
    catalog?: ProcessCatalogReader;
    dictionaries?: DictionaryReader;
  },
  tx: TransactionClient,
  id: string,
  dto: ProjectTypeUpdateBody,
  actor: ProjectActor | string,
): Promise<ProjectType> {
  const actorId = typeof actor === 'string' ? actor : actor.id;
  const actorObj = typeof actor === 'string' ? undefined : actor;
  // Лок реестра атрибутов и справочника — на любой PATCH: имя, форма и
  // привязки сериализуются между собой и с удалением определения (#646) —
  // иначе гонка даёт FK-ошибку (P2003 → 400) вместо 404/422.
  await deps.registry.lockRegistry(tx);
  await deps.types.lockForms(tx);
  // 404 — до валидации формы (#646): PATCH несуществующего типа с битой
  // формой обязан отвечать 404, а не 422. Чтение — в транзакции под локом:
  // прежняя форма (дельта снятых слотов) не должна устареть.
  const current = await deps.types.findById(id, tx);
  if (!current) throw DomainException.notFound('Project type not found');
  let previousFormIds: string[] = [];
  if (dto.form !== undefined) {
    await assertProjectTypeForm(deps.registry, tx, dto.form);
    previousFormIds = formSlots(current.form).map((slot) => slot.fieldId);
  }
  if (dto.name !== undefined && (await deps.types.nameTaken(dto.name, id, tx))) {
    throw DomainException.conflict('Project type name is already taken');
  }
  if (dto.kindIds !== undefined && dto.kindIds !== null) {
    const alive = await deps.nodeKinds.activeByIds(dto.kindIds);
    if (alive.length !== new Set(dto.kindIds).size) {
      throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node kind is not available', {
        typeId: id,
      });
    }
  }
  if (dto.defaultTabs !== undefined) {
    assertDefaultTabsForHost(dto.defaultTabs, 'project');
  }
  let effectivePatch: ProjectTypeUpdateBody = dto;
  // Проверка дерева папок (#468 п.1–2): валидность узлов/видов/полей-списков и авто-синхронизация kindIds.
  if (dto.folderTree !== undefined && dto.folderTree !== null && dto.folderTree.length > 0) {
    const [activeKinds, definitions] = await Promise.all([
      deps.nodeKinds.list(),
      deps.registry.definitions({}, tx),
    ]);
    const listFieldIds = new Set(
      definitions.filter((d) => d.type === 'enum' || d.type === 'multienum').map((d) => d.id),
    );
    const problems = checkFolderTree(dto.folderTree, {
      knownKindIds: new Set(activeKinds.map((k) => k.id)),
      activeKindIds: new Set(activeKinds.filter((k) => !k.archivedAt).map((k) => k.id)),
      listFieldIds,
    });
    if (problems.length > 0) {
      throw new DomainException(
        ErrorCode.PROJECT_FOLDER_TREE_INVALID,
        'Project folder tree is invalid',
        { typeId: id, problems },
      );
    }
    if (dto.kindIds === undefined) {
      effectivePatch = { ...dto, kindIds: allowedKindIdsFromTree(dto.folderTree) };
    }
  }
  // Проверка схемы типа проекта (#38 п.18): ошибки и неавторизованные авто-вехи блокируют сохранение.
  if (dto.scheme !== undefined && deps.workflowBridge?.getProjectInstanceWorkflow) {
    const wf = await deps.workflowBridge.getProjectInstanceWorkflow(current.workflowId, false, tx);
    if (wf) {
      const prevScheme = projectSchemeOf(current.scheme);
      if (actorObj) {
        assertNoRestrictedAutoMilestonesAdded({
          user: actorObj,
          previousScheme: prevScheme,
          nextScheme: dto.scheme,
          transitions: wf.document.transitions,
        });
      }
      await validateProjectSchemeOrThrow(
        {
          customFields: deps.registry,
          nodeKinds: deps.nodeKinds,
          catalog: deps.catalog,
          dictionaries: deps.dictionaries,
        },
        {
          projectTypeId: id,
          folderTree: dto.folderTree !== undefined ? dto.folderTree : (current.folderTree ?? null),
          roles: current.roles ?? [],
          workflowDoc: wf.document,
          scheme: dto.scheme,
          actor: actorObj,
          previousScheme: prevScheme,
        },
        tx,
      );
    }
  }
  const updated = await deps.types.update(tx, id, effectivePatch);
  if (!updated) throw DomainException.notFound('Project type not found');
  if (dto.form !== undefined) {
    await syncProjectTypeForm(deps.registry, tx, id, dto.form, previousFormIds);
  }
  await emitProjectTypeChanged(deps.eventBus, tx, id, 'updated', Object.keys(dto), actorId);
  return updated;
}
