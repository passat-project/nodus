/**
 * Свой маршрут «Комплекта» для свежей песочницы (#632, пакет 2c): тип
 * процесса, три стадии («В разработке → Выдано в печать → Завершено»), окно
 * выдачи на первом шаге и кнопка возврата в меню «Ещё».
 *
 * Ветка работает, когда тип с кодом `kit` ещё не создан — обычный случай
 * свежей песочницы: `pnpm live-stack up` сеет БД ДО старта api, поэтому
 * системный каталог «Процессов» (ADR-0021) наш тип уже не создаёт (находит
 * по коду и видит `customizedAt`).
 */
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import {
  BACK_CODE,
  BACK_NAME,
  buildIssueForm,
  CATALOG_REVISION,
  emptyForm,
  ROUTE_IDS,
  routeRules,
  TYPE_CODE,
  WORKFLOW_CODE,
  type KomplektRoute,
  type RouteArgs,
} from './seed-formulas-support.js';

/** Детерминированные UUID из посева Б10 (`20261214110000_seed_b10_kit_catalog`). */
const KIT_FILE_FIELD_ID = '55700000-0000-4000-8000-000000000001';
const KIT_FILE_LOCK = [`cf.${KIT_FILE_FIELD_ID}`];

/** Тип + маршрут + стадии + переходы демо-мира «Разработка комплекта» (согласовано с Б10 #557). */
export async function createRoute(prisma: PrismaClient, args: RouteArgs): Promise<KomplektRoute> {
  const now = new Date();
  const typeName = 'Разработка комплекта';
  const scheme = await prisma.workflowScheme.upsert({
    where: { code: 'default' },
    update: {},
    create: { code: 'default', name: 'Схема по умолчанию', isDefault: true },
  });
  await prisma.processType.create({
    data: {
      id: ROUTE_IDS.type,
      code: TYPE_CODE,
      name: typeName,
      category: 'task',
      icon: 'file-text',
      color: 'info',
      description: 'Первичная разработка комплекта: от костяка до выдачи в печать и госорганов',
      sortOrder: 2,
      config: {
        creation: {
          excludedProjectTypeIds: [],
          // Демо-мир формул (#632) держит комплекты в папках вида «Здание по генплану»
          // и проверяет перенос между зданиями — не ограничиваем видом «Комплект».
          folderKindId: null,
          withoutProject: false,
        },
      } as Prisma.InputJsonValue,
      // Правился сидом: каталог «засев один раз» не перетирает (ADR-0021).
      customizedAt: now,
      catalogRevision: CATALOG_REVISION,
    },
  });
  // Привязываем атрибут «Файл» к типу «Разработка комплекта», если миграция Б10 его посеяла.
  const fileDef = await prisma.fieldDefinition.findUnique({
    where: { id: KIT_FILE_FIELD_ID },
    select: { id: true },
  });
  if (fileDef) {
    await prisma.fieldBinding.createMany({
      data: [
        { definitionId: KIT_FILE_FIELD_ID, targetKind: 'process_type', targetId: ROUTE_IDS.type },
      ],
      skipDuplicates: true,
    });
  }
  await prisma.workflow.create({
    data: {
      id: ROUTE_IDS.workflow,
      code: WORKFLOW_CODE,
      name: typeName,
      kind: 'task',
      isSystem: false,
      version: 1,
      publishedAt: now,
      publishedById: args.adminId,
      customizedAt: now,
      catalogRevision: CATALOG_REVISION,
    },
  });
  await prisma.workflowSchemeEntry.create({
    data: { schemeId: scheme.id, processTypeId: ROUTE_IDS.type, workflowId: ROUTE_IDS.workflow },
  });
  const stageSkeleton = 'c0000000-0000-4000-8000-000000000414';
  const stageHanded = 'c0000000-0000-4000-8000-000000000415';
  const stageReview = 'c0000000-0000-4000-8000-000000000416';
  const stageCancelled = 'c0000000-0000-4000-8000-000000000417';
  await prisma.workflowStage.createMany({
    data: [
      {
        id: ROUTE_IDS.stageDevelopment,
        workflowId: ROUTE_IDS.workflow,
        code: 'in_development',
        name: 'В разработке',
        color: 'neutral',
        sortOrder: 0,
        systemState: 'backlog',
        isInitial: true,
      },
      {
        id: stageSkeleton,
        workflowId: ROUTE_IDS.workflow,
        code: 'skeleton_ready',
        name: 'Костяк готов',
        color: 'info',
        sortOrder: 1,
        systemState: 'active',
      },
      {
        id: ROUTE_IDS.stagePrint,
        workflowId: ROUTE_IDS.workflow,
        code: 'sent_to_print',
        name: 'Выдано в печать',
        color: 'info',
        sortOrder: 2,
        systemState: 'active',
        resultIssued: true,
        readOnlyFields: KIT_FILE_LOCK,
      },
      {
        id: stageHanded,
        workflowId: ROUTE_IDS.workflow,
        code: 'handed_over',
        name: 'Передано по накладной',
        color: 'success',
        sortOrder: 3,
        systemState: 'active',
        resultIssued: true,
        readOnlyFields: KIT_FILE_LOCK,
      },
      {
        id: stageReview,
        workflowId: ROUTE_IDS.workflow,
        code: 'state_review',
        name: 'Согласование в госорганах',
        color: 'warning',
        sortOrder: 4,
        systemState: 'active',
        resultIssued: true,
        readOnlyFields: KIT_FILE_LOCK,
      },
      {
        id: ROUTE_IDS.stageFinished,
        workflowId: ROUTE_IDS.workflow,
        code: 'finished',
        name: 'Завершено',
        color: 'success',
        sortOrder: 5,
        systemState: 'closed',
        outcome: 'success',
        resultIssued: true,
        readOnlyFields: KIT_FILE_LOCK,
      },
      {
        id: stageCancelled,
        workflowId: ROUTE_IDS.workflow,
        code: 'cancelled',
        name: 'Отменено',
        color: 'danger',
        sortOrder: 6,
        systemState: 'closed',
        outcome: 'cancelled',
        readOnlyFields: KIT_FILE_LOCK,
      },
    ],
  });
  await prisma.workflowTransition.createMany({
    data: [
      {
        id: ROUTE_IDS.transitionPrint,
        workflowId: ROUTE_IDS.workflow,
        code: 'to_sent_to_print',
        name: args.transitionName,
        fromStageId: ROUTE_IDS.stageDevelopment,
        toStageId: ROUTE_IDS.stagePrint,
        display: 'primary',
        intent: 'action',
        sortOrder: 0,
        rules: routeRules(),
        form: buildIssueForm(args) as unknown as Prisma.InputJsonValue,
      },
      {
        id: 'c0000000-0000-4000-8000-000000000424',
        workflowId: ROUTE_IDS.workflow,
        code: 'to_handed_over',
        name: 'Передать по накладной',
        fromStageId: ROUTE_IDS.stagePrint,
        toStageId: stageHanded,
        display: 'primary',
        intent: 'action',
        sortOrder: 1,
        rules: routeRules(),
        form: emptyForm(),
      },
      {
        id: 'c0000000-0000-4000-8000-000000000425',
        workflowId: ROUTE_IDS.workflow,
        code: 'to_state_review',
        name: 'Направить в госорганы',
        fromStageId: stageHanded,
        toStageId: stageReview,
        display: 'primary',
        intent: 'action',
        sortOrder: 2,
        rules: routeRules(),
        form: emptyForm(),
      },
      {
        id: ROUTE_IDS.transitionFinish,
        workflowId: ROUTE_IDS.workflow,
        code: 'to_finished',
        name: 'Завершить',
        fromStageId: stageReview,
        toStageId: ROUTE_IDS.stageFinished,
        display: 'primary',
        intent: 'action',
        sortOrder: 3,
        rules: routeRules(),
        form: emptyForm(),
      },
      {
        id: 'c0000000-0000-4000-8000-000000000426',
        workflowId: ROUTE_IDS.workflow,
        code: 'close_issued',
        name: 'Завершить выпуск',
        fromStageId: null,
        toStageId: ROUTE_IDS.stageFinished,
        display: 'menu',
        intent: 'action',
        sortOrder: 4,
        rules: routeRules(),
        form: emptyForm(),
      },
      {
        id: ROUTE_IDS.transitionBack,
        workflowId: ROUTE_IDS.workflow,
        code: BACK_CODE,
        name: BACK_NAME,
        fromStageId: ROUTE_IDS.stagePrint,
        toStageId: ROUTE_IDS.stageDevelopment,
        display: 'menu',
        intent: 'action',
        sortOrder: 5,
        rules: routeRules(),
        form: emptyForm(),
      },
      {
        id: 'c0000000-0000-4000-8000-000000000427',
        workflowId: ROUTE_IDS.workflow,
        code: 'cancel',
        name: 'Отменить',
        fromStageId: null,
        toStageId: stageCancelled,
        display: 'menu',
        intent: 'service',
        sortOrder: 6,
        rules: routeRules(),
        form: emptyForm(),
      },
    ],
  });
  return {
    typeId: ROUTE_IDS.type,
    workflowId: ROUTE_IDS.workflow,
    stageIds: { initial: ROUTE_IDS.stageDevelopment },
  };
}
