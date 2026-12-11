/**
 * Демо-мир формул ячеек (#632, пакет 2c) — ПЕСОЧНИЦА (`nodus_night`), не прод.
 *
 * Мир повторяет принятый владельцем UI-чекпоинт (моки `formula-demo-*`):
 * тип задачи «Комплект» с формулой шифра `{Проект · Шифр}-{Здание · № по ГП}-
 * {Марка}{Номер}`, вид папки «Здание» с атрибутом «№ по ГП», два здания с
 * комплектами (перенос между ними меняет шифр), окно перехода с
 * формулой-подстановкой «Изм.», конфиденциальный комплект и секретный проект
 * (критерий 5 — утечек нет), ячейка с ошибкой (критерий 4).
 *
 * Данные пишутся штатными моделями Prisma (как остальной сид): значение
 * атрибута — JSONB `custom_fields` по id определения, формула — `default_formula`
 * привязки. AST проверяется контрактом (`assertFormula`): сид падает, если язык
 * формул разошёлся с данными, а не кладёт в БД мусор.
 *
 * Включается только в песочной БД или явным `SEED_FORMULA_DEMO=1`: демо-задачи
 * и секретный проект в проде не нужны (данные песочницы — night-контур).
 */
import type { CustomFieldType } from '@nodus/contracts';
import { SYSTEM_FIELD_IDS } from '@nodus/contracts';
import type { FormulaFieldMeta } from '@nodus/formula-engine';

import { keyBetween } from '../src/core/lib/fractional-index.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { seedZeroDivisionDemo } from './seed-formulas-extras.js';
import { ensureProjectWorkflowCopy } from './seed-project-workflow.js';
import {
  addKindSlot,
  assertFormula,
  bind,
  cipherFormula,
  DEMO,
  ensureDefinition,
  formulaDemoEnabled,
  issueFormula,
  mergeCustomFields,
  type FormulaDemo,
} from './seed-formulas-support.js';
import { seedKomplektRoute } from './seed-formulas-workflow.js';

/** Атрибуты мира: тип, подсказка, порядок в реестре (id — из общего JSON). */
const ATTRIBUTES = [
  {
    key: 'cipher',
    type: 'text',
    hint: 'Считается формулой типа: шифр проекта — № по ГП здания — марка и номер',
    sortOrder: 10,
  },
  { key: 'number', type: 'number', hint: 'Порядковый номер в папке', sortOrder: 11 },
  { key: 'buildingGp', type: 'text', hint: 'Номер здания по генеральному плану', sortOrder: 12 },
  {
    key: 'issue',
    type: 'text',
    hint: 'Изменение на момент выдачи — подставляется формулой окна',
    sortOrder: 13,
  },
  {
    key: 'coefficient',
    type: 'number',
    hint: 'Демо ошибки формулы: деление на ноль',
    sortOrder: 14,
  },
] as const satisfies readonly {
  key: keyof FormulaDemo['fields'];
  type: CustomFieldType;
  hint: string;
  sortOrder: number;
}[];

export async function seedFormulaWorld(
  prisma: PrismaClient,
  databaseUrl: string | undefined,
): Promise<void> {
  if (!formulaDemoEnabled(databaseUrl)) {
    console.log('Формулы #632: демо-мир не сеется (не песочница; явно — SEED_FORMULA_DEMO=1)');
    return;
  }
  const admin = await prisma.user.findFirst({
    where: { email: 'admin@nodus.by' },
    select: { id: true },
  });
  const buildingKind = await prisma.nodeKind.findFirst({
    where: { name: 'Здание по генплану' },
    select: { id: true },
  });
  const projectType = await prisma.projectType.findFirst({
    where: { name: 'Договор' },
    select: { id: true, workflowId: true },
  });
  const marka = await prisma.fieldDefinition.findUnique({
    where: { id: DEMO.fields.marka.id },
    select: { id: true, number: true, type: true },
  });
  const projectCode = await prisma.fieldDefinition.findUnique({
    where: { id: SYSTEM_FIELD_IDS.projectCode },
    select: { id: true, number: true, type: true },
  });
  if (!admin || !buildingKind || !projectType || !marka || !projectCode) {
    console.warn(
      'Формулы #632: демо-мир пропущен — нет admin@nodus.by, вида «Здание по генплану», ' +
        'типа «Договор», атрибутов «Марка»/«Шифр» (сид гоняется после миграций)',
    );
    return;
  }

  const fields: Partial<
    Record<(typeof ATTRIBUTES)[number]['key'], { id: string; number: number }>
  > = {};
  for (const attribute of ATTRIBUTES) {
    fields[attribute.key] = await ensureDefinition(prisma, {
      id: DEMO.fields[attribute.key].id,
      name: DEMO.fields[attribute.key].name,
      type: attribute.type,
      hint: attribute.hint,
      sortOrder: attribute.sortOrder,
    });
  }
  const cipher = fields.cipher!;
  const komplektNumber = fields.number!;
  const buildingGp = fields.buildingGp!;
  const issue = fields.issue!;
  const coefficient = fields.coefficient!;

  const numbers = {
    projectCode: projectCode.number,
    buildingGp: buildingGp.number,
    marka: marka.number,
    komplektNumber: komplektNumber.number,
    kindId: buildingKind.id,
  };
  const meta = new Map<number, FormulaFieldMeta>([
    [projectCode.number, { number: projectCode.number, type: projectCode.type as CustomFieldType }],
    [marka.number, { number: marka.number, type: marka.type as CustomFieldType }],
    [buildingGp.number, { number: buildingGp.number, type: 'text' }],
    [komplektNumber.number, { number: komplektNumber.number, type: 'number' }],
  ]);
  const cipherAst = cipherFormula(numbers);
  const issueAst = issueFormula(numbers);
  assertFormula(cipherAst, meta, 'text', true);
  assertFormula(issueAst, meta, 'text', false);

  const route = await seedKomplektRoute(prisma, {
    adminId: admin.id,
    typeName: DEMO.typeName,
    transitionName: DEMO.transitionName,
    issueFieldId: issue.id,
    issueFormula: issueAst,
  });
  if (!route) return;

  await bind(prisma, komplektNumber.id, 'process_type', route.typeId);
  await bind(prisma, cipher.id, 'process_type', route.typeId, cipherAst);
  await bind(prisma, marka.id, 'process_type', route.typeId);
  await bind(prisma, issue.id, 'process_type', route.typeId);
  await bind(prisma, coefficient.id, 'process_type', route.typeId);
  await bind(prisma, buildingGp.id, 'node_kind', buildingKind.id);
  await addKindSlot(prisma, buildingKind.id, buildingGp.id);

  const markItems = await prisma.dictionaryItem.findMany({
    where: { dictionary: { code: 'set-mark' }, code: { in: ['КЖ', 'КМ', 'АР'] } },
    select: { id: true, code: true },
  });

  // Ре-сид ВОССТАНАВЛИВАЕТ демо-мир (A10-04): раньше `update: {}` оставлял
  // переименованный проект, стёртый шифр и перенесённые задачи — приёмка
  // после первого прогона шла по другим данным. Обновляются ТОЛЬКО поля,
  // которые задаёт сид (имя, тип, руководитель, видимость, шифр); значения
  // прочих атрибутов сливаются поверх, а не затираются.
  for (const project of [
    { ...DEMO.project, visibility: 'open' as const },
    { ...DEMO.secretProject, visibility: 'secret' as const },
  ]) {
    const copied = await ensureProjectWorkflowCopy(
      prisma,
      project.id,
      projectType.workflowId,
      admin.id,
    );
    if (!copied) continue;
    const current = await prisma.project.findUnique({
      where: { id: project.id },
      select: { customFields: true, workflowId: true },
    });
    const demo = {
      name: project.name,
      typeId: projectType.id,
      managerId: admin.id,
      visibility: project.visibility,
      customFields: mergeCustomFields(current?.customFields, {
        [SYSTEM_FIELD_IDS.projectCode]: project.cipher,
      }),
    };
    // Если существующий проект раньше ссылался на общий шаблон типа, переводим его на личную копию.
    const fixSharedWf =
      current && current.workflowId === projectType.workflowId
        ? {
            workflowId: copied.workflowId,
            stageId: copied.initialStageId,
            systemState: copied.systemState,
          }
        : {};
    await prisma.project.upsert({
      where: { id: project.id },
      update: { ...demo, ...fixSharedWf },
      create: {
        id: project.id,
        creatorId: admin.id,
        workflowId: copied.workflowId,
        stageId: copied.initialStageId,
        systemState: copied.systemState,
        ...demo,
      },
    });
    // Участие руководителя (проекция Р2): без строки секретный проект не
    // попадает в журнал даже его руководителю — видимость идёт по участию.
    await prisma.projectParticipant.createMany({
      data: [{ projectId: project.id, userId: admin.id, source: 'manager' }],
      skipDuplicates: true,
    });
  }

  const buildings = [
    { ...DEMO.buildings.one, projectId: DEMO.project.id },
    { ...DEMO.buildings.two, projectId: DEMO.project.id },
    { ...DEMO.buildings.secret, projectId: DEMO.secretProject.id },
  ];
  // Демо-поля папки (место, вид, имя, порядок, «№ по ГП») — из сида; прочие
  // значения атрибутов папки сохраняются слиянием.
  let prevBuildingOrder: string | null = null;
  for (const building of buildings) {
    const current = await prisma.projectNode.findUnique({
      where: { id: building.id },
      select: { customFields: true },
    });
    prevBuildingOrder = keyBetween(prevBuildingOrder, null);
    const demo = {
      projectId: building.projectId,
      kindId: buildingKind.id,
      name: building.name,
      order: prevBuildingOrder,
      customFields: mergeCustomFields(current?.customFields, { [buildingGp.id]: building.gp }),
    };
    await prisma.projectNode.upsert({
      where: { id: building.id },
      update: demo,
      create: { id: building.id, ...demo },
    });
  }

  const tasks = [
    {
      ...DEMO.tasks.komplektA,
      projectId: DEMO.project.id,
      nodeId: DEMO.buildings.one.id,
      confidential: false,
    },
    {
      ...DEMO.tasks.komplektB,
      projectId: DEMO.project.id,
      nodeId: DEMO.buildings.two.id,
      confidential: false,
    },
    {
      ...DEMO.tasks.confidential,
      projectId: DEMO.project.id,
      nodeId: DEMO.buildings.one.id,
      confidential: true,
    },
    {
      ...DEMO.tasks.secret,
      projectId: DEMO.secretProject.id,
      nodeId: DEMO.buildings.secret.id,
      confidential: false,
    },
  ];
  // Задача: демо-поля (место, тип/маршрут, имя, конфиденциальность, «Марка»/
  // «Номер») ре-сид восстанавливает; стадия, ответственный и прочие значения
  // атрибутов — состояние приёмки, его не трогаем (только при создании).
  let seededTasks = 0;
  let prevStageOrder: string | null = null;
  const missingMarks: string[] = [];
  for (const task of tasks) {
    const markId = markItems.find((item) => item.code === task.mark)?.id;
    if (!markId) {
      // Молчаливый `continue` оставлял демо-мир без комплекта (A10-05): e2e
      // падал на отсутствующей строке, а причина не была видна в логе сида.
      missingMarks.push(task.mark);
      console.warn(
        `Формулы #632: комплект «${task.title}» не сеян — в справочнике «Марки комплектов» ` +
          `нет варианта «${task.mark}» (нужны КЖ/КМ/АР; сид идёт после миграций)`,
      );
      continue;
    }
    const current = await prisma.task.findUnique({
      where: { id: task.id },
      select: { customFields: true },
    });
    const demo = {
      title: task.title,
      typeId: route.typeId,
      workflowId: route.workflowId,
      projectId: task.projectId,
      nodeId: task.nodeId,
      confidential: task.confidential,
      customFields: mergeCustomFields(current?.customFields, {
        [komplektNumber.id]: task.number,
        [marka.id]: markId,
      }),
    };
    // Валидный ключ fractional-index через штатный генератор (без хвостового '0', #1448).
    prevStageOrder = keyBetween(prevStageOrder, null);
    const validStageOrder = prevStageOrder;
    await prisma.task.upsert({
      where: { id: task.id },
      update: { ...demo, stageOrder: validStageOrder },
      create: {
        id: task.id,
        ...demo,
        stageId: route.stageIds.initial,
        systemState: 'backlog',
        stageOrder: validStageOrder,
        priority: 'normal',
        creatorId: admin.id,
        assigneeId: admin.id,
      },
    });
    seededTasks += 1;
  }
  const uniqueMarks = [...new Set(missingMarks)];
  console.log(
    `Формулы #632: сеяно ${seededTasks}/${tasks.length} комплектов` +
      (uniqueMarks.length > 0
        ? ` (пропущено ${missingMarks.length}: нет марки ${uniqueMarks.join(', ')})`
        : ''),
  );

  await seedZeroDivisionDemo(prisma, meta, coefficient.id, admin.id);

  console.log('Формулы #632: демо-мир песочницы посеян');
}
