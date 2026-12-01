import { Injectable, type OnApplicationBootstrap, Inject, Optional } from '@nestjs/common';
import { OUTGOING_FIELD_IDS, WORKFLOW_EVENTS } from '@nodus/contracts';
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
import { NODE_REF_READER, type NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import {
  CATALOG_PROCESS_TYPES,
  DEFAULT_SCHEME,
  catalogPostFunctions,
  type CatalogStage,
  type CatalogProcessType,
  type CatalogTransition,
  type CatalogWorkflow,
} from './system-catalog.js';
import { parseRules, parsePress } from '../workflow/transition-rules.js';
import { parseForm } from '../workflow/transition-form.js';
import { catalogUuid } from './catalog-ids.js';
import { createCatalogRefs, resolveCatalogRefs, type CatalogRefs } from './catalog-refs.js';
import { seedActions, seedRules, seedTemplates } from './catalog-seed.js';
import { CatalogRepository, type CatalogStageData } from './catalog.repository.js';

/** Стадия засеяна; `restate` — каталог сменил её группу (задачи — фоном). */
interface SeededStage {
  id: string;
  restate: boolean;
}

/** id каталога, известные до записи строк (#463): типы и шаблоны — от кодов,
 *  кнопки — существующие из БД или детерминированные для новых. */
interface CatalogIds {
  types: ReadonlyMap<string, string>;
  /** Ключ — `<typeCode>/<templateCode>`. */
  templates: ReadonlyMap<string, string>;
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
      // Типы — первыми: ссылки `@type:` маршрута резолвятся по id типа.
      const typeIds = new Map<string, string>();
      for (const { type: typeDef } of CATALOG_PROCESS_TYPES) {
        // Серия нумерации (#55): создаётся до типа — её id ложится в
        // config.numbering, из которого движок выдаёт номер.
        const series = typeDef.numbering
          ? await this.repo.ensureSeries(tx, typeDef.numbering)
          : null;
        // «Где создаётся» (#665): посев новых типов — везде и без проекта,
        // кроме документных работ внутри проекта (комплект, изменение).
        const folderKindId = typeDef.folderKindName
          ? await this.nodeKinds.kindIdByName(typeDef.folderKindName)
          : null;
        const config: Record<string, unknown> = {
          creation: {
            excludedProjectTypeIds: [],
            folderKindId,
            withoutProject: typeDef.withoutProject ?? true,
          },
          ...(series ? { numbering: { seriesId: series.id } } : {}),
        };
        const type = await this.repo.ensureType(tx, {
          code: typeDef.code,
          name: typeDef.name,
          category: typeDef.category,
          direction: typeDef.direction ?? null,
          icon: typeDef.icon,
          color: typeDef.color,
          description: typeDef.description,
          config,
        });
        if (!type) {
          // Имя занято пользовательским типом (своё «Комплект» до системного,
          // #467): системный не сеем — дубль имён собьёт выбор типа; старт
          // не рушим. Схема/маршрут/шаблоны тоже не создаются.
          this.logger.warn(
            { type: typeDef.code, name: typeDef.name },
            'catalog.skip_name_clash: имя занято пользовательским типом',
          );
          continue;
        }
        typeIds.set(typeDef.code, type.id);
        // Привязка системных атрибутов исходящего письма (#464): на свежей БД
        // миграция выполнялась до появления `process_types`, поэтому страхуем
        // привязку идемпотентным `syncPlaceBindings` в бутстрапе.
        if (typeDef.code === 'letter-outgoing' && this.customFields) {
          const allDefs = await this.customFields.definitions({}, tx);
          const wanted = [OUTGOING_FIELD_IDS.approvers, OUTGOING_FIELD_IDS.signers].filter((id) =>
            allDefs.some((d) => d.id === id),
          );
          if (wanted.length > 0) {
            await this.customFields.syncPlaceBindings(
              { kind: 'process_type', id: type.id },
              wanted,
              [],
              tx,
            );
          }
        }
      }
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
        await this.seedOnce(tx, { id: typeId, def: typeDef }, workflow.id, workflowDef, {
          types: typeIds,
          templates: templateIds,
        });
      }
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
    await this.repo.applyTypeRevision(
      tx,
      type.id,
      { name, icon, color, description, sortOrder },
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
      const seeded = await this.seedStage(tx, workflowId, s, index);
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
    const refs = createCatalogRefs({
      workflowCode: def.code,
      stages: stageIds,
      transitions: new Map([...transitions].map(([code, row]) => [code, row.id])),
      templates: ids.templates,
      types: ids.types,
      foreignTransition: (workflowCode, code) => this.foreignTransitionId(tx, workflowCode, code),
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
      await this.seedTransition(tx, workflowId, t, index, stageIds, refs, transitions.get(t.code)!);
    }

    const ctx = { tx, repo: this.repo, workflowId, workflowCode: def.code, stages: stageIds, refs };
    const archivedActions = await seedActions(ctx, def.actions ?? []);
    if (archivedActions.length > 0) {
      this.logger.info(
        { workflow: def.code, codes: archivedActions },
        'workflows: действия вне каталога ревизии заархивированы',
      );
    }
    await seedRules(ctx, def.rules ?? []);

    const version = await this.repo.applyWorkflowRevision(tx, workflowId, def.revision);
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

  /** Кнопка чужого маршрута для `@transition:<workflowCode>/<code>` (#463):
   *  null — маршрут не засеян, кнопки нет или она в архиве. */
  private async foreignTransitionId(
    tx: TransactionClient,
    workflowCode: string,
    code: string,
  ): Promise<string | null> {
    const workflowId = await this.repo.findWorkflowIdByCode(tx, workflowCode);
    if (!workflowId) return null;
    const row = await this.repo.findTransition(tx, workflowId, code);
    return row && row.archivedAt === null ? row.id : null;
  }

  private async seedStage(
    tx: TransactionClient,
    workflowId: string,
    s: CatalogStage,
    index: number,
  ): Promise<SeededStage> {
    const want: CatalogStageData = {
      name: s.name,
      color: s.color,
      sortOrder: index,
      systemState: s.systemState,
      outcome: s.outcome ?? null,
      isInitial: s.isInitial ?? false,
    };
    const found = await this.repo.findStage(tx, workflowId, s.code);
    if (!found) {
      const created = await this.repo.createStage(tx, workflowId, s.code, want);
      return { id: created.id, restate: false };
    }
    const drift = stageDrift(
      {
        name: found.name,
        color: found.color,
        sortOrder: found.sortOrder,
        systemState: found.systemState,
        outcome: found.outcome,
        isInitial: found.isInitial,
      },
      want,
    );
    if (drift) await this.repo.updateStage(tx, found.id, drift);
    const restate = drift?.systemState !== undefined;
    if (restate) {
      this.logger.warn(
        { workflow: workflowId, stage: s.code, systemState: want.systemState },
        'workflows: каталог сменил группу статуса — сущности пересчитаются фоном',
      );
    }
    return { id: found.id, restate };
  }

  private async seedTransition(
    tx: TransactionClient,
    workflowId: string,
    t: CatalogTransition,
    index: number,
    stageIds: Map<string, string>,
    refs: CatalogRefs,
    row: { id: string; exists: boolean },
  ): Promise<void> {
    const rules = await resolveCatalogRefs(
      { ...t.rules, steps: catalogPostFunctions(t, stageIds) },
      refs,
    );
    const data = {
      name: t.name,
      fromStageId: t.from === null ? null : stageIds.get(t.from)!,
      toStageId: stageIds.get(t.to)!,
      display: t.display,
      intent: t.intent ?? 'action',
      sortOrder: index,
      rules: parseRules(rules),
      form: parseForm(t.form ?? {}),
      // Сбор отметок (#434): умолчания схемы (`order`, `excludeAuthor`)
      // дозаполняет разбор — в БД ложится опубликованная настройка.
      press: parsePress(t.press ?? null),
    };
    if (row.exists) await this.repo.updateTransition(tx, row.id, data);
    else await this.repo.createTransition(tx, workflowId, t.code, data, row.id);
  }
}

/** Поля системной стадии, разошедшиеся с каталогом (null — совпадает). */
export function stageDrift(
  found: CatalogStageData,
  want: CatalogStageData,
): Partial<CatalogStageData> | null {
  const drift: Partial<CatalogStageData> = {};
  if (found.name !== want.name) drift.name = want.name;
  if (found.color !== want.color) drift.color = want.color;
  if (found.sortOrder !== want.sortOrder) drift.sortOrder = want.sortOrder;
  if (found.systemState !== want.systemState) drift.systemState = want.systemState;
  if (found.outcome !== want.outcome) drift.outcome = want.outcome;
  if (found.isInitial !== want.isInitial) drift.isInitial = want.isInitial;
  return Object.keys(drift).length > 0 ? drift : null;
}
