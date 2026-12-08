import { Injectable, type OnApplicationBootstrap, Inject, Optional } from '@nestjs/common';
import { WORKFLOW_EVENTS } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import { NODE_REF_READER, type NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import {
  NODE_KIND_CATALOG_SEEDER,
  type NodeKindCatalogSeeder,
} from '../../projects/ports/node-kind-catalog-seeder.port.js';
import {
  PROJECT_TYPE_CATALOG_SEEDER,
  type ProjectTypeCatalogSeeder,
} from '../../projects/ports/project-type-catalog-seeder.port.js';
import {
  SAVED_VIEW_CATALOG_SEEDER,
  type SavedViewCatalogSeeder,
} from '../../views/ports/saved-view-catalog-seeder.port.js';
import {
  CATALOG_NODE_KINDS,
  CATALOG_PROCESS_TYPES,
  CATALOG_PROJECT_TYPES,
  CATALOG_PROJECT_WORKFLOW_PATCHES,
  CATALOG_SAVED_VIEWS,
  DEFAULT_SCHEME,
  type CatalogProcessType,
  type CatalogWorkflow,
} from './system-catalog.js';
import { catalogUuid } from './catalog-ids.js';
import {
  resolveTypeCreationForm,
  seedActions,
  seedCatalogNodeKinds,
  seedRules,
  seedTemplates,
  seedTypeFieldBindings,
} from './catalog-seed.js';
import {
  buildRuntimeCatalogRefs,
  buildTypeConfigPatch,
  ensureCatalogProcessTypes,
  seedCatalogProjectTypes,
  seedCatalogProjectWorkflows,
  seedCatalogSavedViews,
} from './catalog-seed-project.js';
import { seedCatalogStage, seedCatalogTransition } from './catalog-seed-stages.js';
export { stageDrift } from './catalog-seed.js';
import { CatalogRepository } from './catalog.repository.js';

/** id каталога, известные до записи строк (#463): типы и шаблоны — от кодов,
 *  кнопки — существующие из БД или детерминированные для новых. */
interface CatalogIds {
  types: ReadonlyMap<string, string>;
  /** Ключ — `<typeCode>/<templateCode>`. */
  templates: ReadonlyMap<string, string>;
  /** Карта UUID атрибута → его внутренний `FieldDefinition.number`. */
  fieldNumbers: ReadonlyMap<string, number>;
}

/**
 * Бутстрап системного каталога «Процессов» (ADR-0020/0021/0024): «засев один
 * раз». Пока сущность не правили руками (`customizedAt IS NULL`) и её
 * ревизия меньше текущей — применяется ревизия каталога (создание
 * недостающего, обновление по `code`, архивация живых переходов и действий
 * вне каталога). Настроенное не трогается НИКОГДА (лог
 * `catalog.skip_customized`) — правки владельца переживают рестарты.
 * Применённая ревизия маршрута — системная публикация: версия++ и событие
 * `workflow.published`, чей outbox-обработчик пересчитывает сущности стадий
 * со сменой группы тем же фоновым заданием, что и публикация редактора
 * (события, «Мой план», completedAt — одна точка адаптера). Идемпотентен;
 * гонка двух стартов разрешается уникальными ключами (повтор проходит по
 * ветке «уже есть»).
 *
 * Порядок засева (#463): типы → шаблоны задач типа (#436) → маршруты
 * (стадии → кнопки → действия #633 → правила #448). Ссылки в JSON шагов,
 * условий, проверок и событий адресуются КОДАМИ (`@stage:`,
 * `@transition:`, `@template:`, `@type:` — см. `catalog-refs.ts`) и
 * подменяются на id в той же транзакции; неизвестный код — ошибка засева.
 * Личный шаблон «Моего плана» — данные модуля задач (временное исключение
 * ADR-0024 до #438/#439), сеет PersonalTemplateBootstrap там.
 */
@Injectable()
export class CatalogBootstrap implements OnApplicationBootstrap {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly repo: CatalogRepository,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
    // Вид папки для «где создаётся» (#665): читаем справочник проектов портом.
    @Inject(NODE_REF_READER) private readonly nodeKinds: NodeRefReader,
    // Реестр атрибутов (#464): привязка системных атрибутов исходящего типа
    // при засеве на чистой БД (до появления строки `process_types` в миграции).
    @Optional() @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields?: CustomFieldRegistry,
    // Засев конфигурации системных видов папок («засев один раз», #557).
    @Optional()
    @Inject(NODE_KIND_CATALOG_SEEDER)
    private readonly nodeKindSeeder?: NodeKindCatalogSeeder,
    // Засев конфигурации системных типов проектов («засев один раз», #638).
    @Optional()
    @Inject(PROJECT_TYPE_CATALOG_SEEDER)
    private readonly projectTypeSeeder?: ProjectTypeCatalogSeeder,
    // Засев системных сохранённых списков («засев один раз», #638).
    @Optional()
    @Inject(SAVED_VIEW_CATALOG_SEEDER)
    private readonly savedViewSeeder?: SavedViewCatalogSeeder,
    // Чтение кодов элементов справочников для `@dict_item:` (#638).
    @Optional()
    @Inject(DICTIONARY_READER)
    private readonly dictionaries?: DictionaryReader,
  ) {
    this.logger.setContext(CatalogBootstrap.name);
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.ensure();
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      await this.ensure(); // параллельный старт создал первым — дочитываем
    }
  }

  async ensure(): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const scheme = await this.repo.ensureDefaultScheme(tx, DEFAULT_SCHEME);
      const liveProjectTypeIds = this.projectTypeSeeder
        ? await this.projectTypeSeeder.liveProjectTypeIds(tx)
        : [];
      // Типы — первыми: ссылки `@type:` маршрута резолвятся по id типа.
      const typeIds = await ensureCatalogProcessTypes({
        tx,
        repo: this.repo,
        logger: this.logger,
        nodeKinds: this.nodeKinds,
        customFields: this.customFields,
        entries: CATALOG_PROCESS_TYPES,
        liveProjectTypeIds,
      });
      // Шаблоны задач (#436): id детерминированы от кодов — ссылки
      // `@template:` резолвятся и у типа, чья строка сеется позже.
      const templateIds = new Map<string, string>();
      for (const { type: typeDef } of CATALOG_PROCESS_TYPES) {
        if (!typeIds.has(typeDef.code)) continue;
        for (const tpl of typeDef.templates ?? []) {
          templateIds.set(
            `${typeDef.code}/${tpl.code}`,
            catalogUuid(typeDef.code, 'template', tpl.code),
          );
        }
      }
      const allFieldDefs = this.customFields ? await this.customFields.definitions({}, tx) : [];
      const fieldNumbers = new Map(allFieldDefs.map((d) => [d.id, d.number] as const));
      const baseRefs = buildRuntimeCatalogRefs({
        tx,
        repo: this.repo,
        dictionaries: this.dictionaries,
        workflowCode: '',
        stages: new Map(),
        transitions: new Map(),
        templates: templateIds,
        types: typeIds,
        fieldNumbers,
      });
      for (const { type: typeDef, workflow: workflowDef } of CATALOG_PROCESS_TYPES) {
        const typeId = typeIds.get(typeDef.code);
        // Тип пропущен (имя занято, #467) — маршрут ему тоже не нужен.
        if (!typeId) continue;
        const workflow = await this.repo.ensureWorkflow(tx, {
          code: workflowDef.code,
          name: workflowDef.name,
          kind: workflowDef.kind,
        });
        await this.repo.ensureSchemeEntry(tx, scheme.id, typeId, workflow.id);
        await this.seedOnce(
          tx,
          { id: typeId, def: typeDef },
          workflow.id,
          workflowDef,
          { types: typeIds, templates: templateIds, fieldNumbers },
          liveProjectTypeIds,
        );
      }
      await seedCatalogNodeKinds(tx, this.nodeKindSeeder, CATALOG_NODE_KINDS, baseRefs);
      await seedCatalogSavedViews(
        tx,
        this.savedViewSeeder,
        CATALOG_SAVED_VIEWS,
        baseRefs,
        this.logger,
      );
      await seedCatalogProjectWorkflows(
        tx,
        this.repo,
        CATALOG_PROJECT_WORKFLOW_PATCHES,
        baseRefs,
        this.logger,
      );
      await seedCatalogProjectTypes(
        tx,
        this.projectTypeSeeder,
        CATALOG_PROJECT_TYPES,
        baseRefs,
        this.logger,
      );
    });
    this.logger.info('workflows: системный каталог маршрутов на месте');
  }

  /** Применение ревизии каталога к типу и маршруту (если не настроено). */
  private async seedOnce(
    tx: TransactionClient,
    type: { id: string; def: CatalogProcessType },
    workflowId: string,
    def: CatalogWorkflow,
    ids: CatalogIds,
    liveProjectTypeIds: readonly string[],
  ): Promise<void> {
    await this.repo.lockWorkflow(tx, workflowId);
    const workflow = await this.repo.seedState(tx, workflowId);
    const typeCustomized = await this.repo.isTypeCustomized(tx, type.id);
    if (workflow.customizedAt !== null || typeCustomized) {
      this.logger.info({ workflow: def.code }, 'catalog.skip_customized: каталог не трогает');
      return;
    }
    if (workflow.catalogRevision >= def.revision) return;

    const { name, icon, color, description, sortOrder } = type.def;
    const typeRefs = buildRuntimeCatalogRefs({
      tx,
      repo: this.repo,
      dictionaries: this.dictionaries,
      workflowCode: def.code,
      stages: new Map(),
      transitions: new Map(),
      templates: ids.templates,
      types: ids.types,
      fieldNumbers: ids.fieldNumbers,
    });
    // Привязки атрибутов сеются только внутри `seedOnce` (ADR-0021 «засев один раз»):
    // если владелец настроил тип или ревизия уже применена — его отвязки и формулы не затираются.
    await seedTypeFieldBindings(
      tx,
      this.customFields,
      type.id,
      type.def.fieldBindings,
      typeRefs,
      ids.fieldNumbers,
    );
    const creationForm = await resolveTypeCreationForm(
      type.def.creationForm,
      typeRefs,
      ids.fieldNumbers,
    );
    const configPatch = buildTypeConfigPatch(type.def, liveProjectTypeIds);
    await this.repo.applyTypeRevision(
      tx,
      type.id,
      { name, icon, color, description, sortOrder, ...(configPatch ? { configPatch } : {}) },
      def.revision,
    );

    // Шаблоны задач типа (#436) — до маршрутов: шаги «Создать задачи по
    // шаблону» ссылаются на них по коду. Существующий шаблон обновляется
    // телом каталога: колонки «правили руками» у `task_templates` нет.
    const templates = type.def.templates ?? [];
    if (templates.length > 0) {
      await seedTemplates(tx, this.repo, { typeId: type.id, typeCode: type.def.code, templates });
    }

    const stageIds = new Map<string, string>();
    const restates: { stageId: string; systemState: string }[] = [];
    for (const [index, s] of def.stages.entries()) {
      const seeded = await seedCatalogStage(this.repo, this.logger, tx, workflowId, s, index);
      stageIds.set(s.code, seeded.id);
      if (seeded.restate) restates.push({ stageId: seeded.id, systemState: s.systemState });
    }

    // Кнопки: id новых детерминированы от кодов каталога — `@transition:`
    // своего маршрута резолвится до записи строки (#463).
    const transitions = new Map<string, { id: string; exists: boolean }>();
    for (const t of def.transitions) {
      const found = await this.repo.findTransition(tx, workflowId, t.code);
      transitions.set(t.code, {
        id: found?.id ?? catalogUuid(def.code, 'transition', t.code),
        exists: found !== null,
      });
    }
    const refs = buildRuntimeCatalogRefs({
      tx,
      repo: this.repo,
      dictionaries: this.dictionaries,
      workflowCode: def.code,
      stages: stageIds,
      transitions: new Map([...transitions].map(([code, row]) => [code, row.id])),
      templates: ids.templates,
      types: ids.types,
      fieldNumbers: ids.fieldNumbers,
    });

    const now = new Date();
    const catalogCodes = new Set(def.transitions.map((t) => t.code));
    for (const live of await this.repo.liveTransitions(tx, workflowId)) {
      if (live.code && !catalogCodes.has(live.code)) {
        await this.repo.archiveTransition(tx, live.id, now);
        this.logger.info(
          { workflow: def.code, code: live.code },
          'workflows: переход вне каталога ревизии заархивирован',
        );
      }
    }
    for (const [index, t] of def.transitions.entries()) {
      await seedCatalogTransition(
        this.repo,
        tx,
        workflowId,
        t,
        index,
        stageIds,
        refs,
        transitions.get(t.code)!,
      );
    }

    const ctx = { tx, repo: this.repo, workflowId, workflowCode: def.code, stages: stageIds, refs };
    const archivedActions = await seedActions(ctx, def.actions ?? []);
    if (archivedActions.length > 0) {
      this.logger.info(
        { workflow: def.code, codes: archivedActions },
        'workflows: действия вне каталога ревизии заархивированы',
      );
    }
    await seedRules(ctx, def.rules ?? [], ids.fieldNumbers);

    const version = creationForm
      ? await this.repo.applyWorkflowRevision(tx, workflowId, def.revision, def.name, creationForm)
      : await this.repo.applyWorkflowRevision(tx, workflowId, def.revision, def.name);
    await this.eventBus.emit(
      tx,
      WORKFLOW_EVENTS.PUBLISHED,
      {
        workflowId,
        typeIds: [type.id],
        version,
        category: def.kind,
        moves: [],
        restates,
      },
      { actorId: null, aggregateType: 'workflow', aggregateId: workflowId },
    );
  }
}
