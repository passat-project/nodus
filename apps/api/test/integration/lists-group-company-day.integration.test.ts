import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PrismaService } from '../../src/core/database/prisma.service.js';
import { setupConditionWorld, type ConditionWorld } from './tasks-condition-world.js';

/** Группировка по дню компании (#1337) на живом PostgreSQL:
 *  - задачи по `deadline` и атрибуту `cf.<uuid>` типа `datetime` (включая переход
 *    через полночь Минска и мусорное значение в JSONB без 500);
 *  - письма по `sentAt` (`to_char(sent_at AT TIME ZONE …)` + фолбэк `their_date`). */
describe.skipIf(!process.env.DATABASE_URL)('группировка по дню компании (#1337)', () => {
  let w: ConditionWorld;
  let prisma: PrismaService;
  let projectId = '';
  let runTag = '';
  let dtFieldId = '';

  beforeAll(async () => {
    w = await setupConditionWorld();
    prisma = w.prisma;
    runTag = `cday${w.runId}`;
    await w.addField('meetingAt', 'datetime');
    dtFieldId = w.field.get('meetingAt')!;

    const projectTypeRow = await prisma.projectType.findFirstOrThrow();
    const projectStage = await prisma.workflowStage.findFirstOrThrow({
      where: { workflowId: projectTypeRow.workflowId, isInitial: true },
    });
    const project = await prisma.project.create({
      data: {
        name: `День компании ${w.runId}`,
        typeId: projectTypeRow.id,
        workflowId: projectTypeRow.workflowId,
        stageId: projectStage.id,
        systemState: projectStage.systemState,
        managerId: w.alice.id,
        creatorId: w.alice.id,
        visibility: 'secret',
      },
    });
    projectId = project.id;
    w.cleanupIds.projects.push(projectId);
    await prisma.projectParticipant.create({
      data: { projectId, userId: w.alice.id, source: 'manager' },
    });
  });

  afterAll(async () => {
    await prisma.task.deleteMany({ where: { title: { startsWith: `Day ${runTag}` } } });
    await w.cleanup();
  });

  it('группирует задачи по deadline и datetime-атрибуту в дне компании без 500 на мусоре', async () => {
    const workflow = await prisma.workflow.findUniqueOrThrow({ where: { code: 'task.default' } });
    const stage = await prisma.workflowStage.findFirstOrThrow({
      where: { workflowId: workflow.id, code: 'new' },
    });
    const base = {
      typeId: w.taskTypeId,
      workflowId: workflow.id,
      stageId: stage.id,
      systemState: 'backlog' as const,
      creatorId: w.alice.id,
      assigneeId: w.alice.id,
      projectId,
    };
    await prisma.task.createMany({
      data: [
        {
          ...base,
          title: `Day ${runTag} 1`,
          stageOrder: `d1${runTag}`,
          deadline: new Date('2026-10-25T08:00:00.000Z'),
          customFields: { [dtFieldId]: '2026-10-25T08:00:00.000Z' } as never,
        },
        {
          ...base,
          title: `Day ${runTag} 2`,
          stageOrder: `d2${runTag}`,
          deadline: new Date('2026-10-25T15:30:00.000Z'),
          customFields: { [dtFieldId]: '2026-10-25T15:30:00.000Z' } as never,
        },
        {
          ...base,
          title: `Day ${runTag} 3`,
          stageOrder: `d3${runTag}`,
          // 21:30Z = 00:30 следующего дня по Минску (UTC+3).
          deadline: new Date('2026-10-25T21:30:00.000Z'),
          customFields: { [dtFieldId]: '2026-10-25T21:30:00.000Z' } as never,
        },
        {
          ...base,
          title: `Day ${runTag} 4`,
          stageOrder: `d4${runTag}`,
          deadline: null,
          // Мусор в JSONB-поле datetime должен дать NULL-группу, а не 500 PG.
          customFields: { [dtFieldId]: 'не-валидная-дата' } as never,
        },
      ],
    });

    const deadlineGroup = JSON.stringify({ field: 'deadline' });
    const resDeadline = await w.fx.api(
      w.alice,
      'GET',
      `/tasks?projectId=${projectId}&scope=all&limit=50&group=${encodeURIComponent(deadlineGroup)}`,
    );
    expect(resDeadline.status, await resDeadline.clone().text()).toBe(200);
    const bodyDeadline = (await resDeadline.json()) as {
      groups: { key: string | null; count: number }[];
    };
    expect(bodyDeadline.groups.map((g) => ({ key: g.key, count: g.count }))).toEqual([
      { key: '2026-10-25', count: 2 },
      { key: '2026-10-26', count: 1 },
      { key: null, count: 1 },
    ]);

    const cfGroup = JSON.stringify({ field: w.cf('meetingAt') });
    const resCf = await w.fx.api(
      w.alice,
      'GET',
      `/tasks?projectId=${projectId}&scope=all&limit=50&group=${encodeURIComponent(cfGroup)}`,
    );
    expect(resCf.status, await resCf.clone().text()).toBe(200);
    const bodyCf = (await resCf.json()) as {
      groups: { key: string | null; count: number }[];
    };
    expect(bodyCf.groups.map((g) => ({ key: g.key, count: g.count }))).toEqual([
      { key: '2026-10-25', count: 2 },
      { key: '2026-10-26', count: 1 },
      { key: null, count: 1 },
    ]);
  });

  it('группирует письма по sentAt в дне компании с объединением с фолбэком their_date', async () => {
    const letterType = await prisma.processType.findUniqueOrThrow({
      where: { code: 'letter-incoming' },
    });
    const letterWorkflow = await prisma.workflow.findUniqueOrThrow({
      where: { code: 'letter.incoming' },
    });
    const stage = await prisma.workflowStage.findFirstOrThrow({
      where: { workflowId: letterWorkflow.id, code: 'new' },
    });
    const series = await prisma.numberSeries.findFirstOrThrow({ where: { prefix: 'Вх' } });
    const common = {
      typeId: letterType.id,
      workflowId: letterWorkflow.id,
      stageId: stage.id,
      systemState: 'backlog' as const,
      direction: 'incoming' as const,
      projectId,
      regSeriesId: series.id,
      regYear: 2026,
      regDate: new Date('2026-10-26T00:00:00.000Z'),
      registeredAt: new Date('2026-10-26T08:00:00.000Z'),
      registrarId: w.alice.id,
      createdBy: w.alice.id,
    };

    const l1 = await prisma.letter.create({
      data: {
        ...common,
        subject: `Письмо sent_at ${runTag}`,
        regNumber: `Вх-2026/${runTag}-1`,
        regSeq: 1,
        // 21:30Z = 00:30 26.10 по Минску → должно совпасть с theirDate = 2026-10-26.
        sentAt: new Date('2026-10-25T21:30:00.000Z'),
        theirDate: null,
      },
    });
    const l2 = await prisma.letter.create({
      data: {
        ...common,
        subject: `Письмо their_date ${runTag}`,
        regNumber: `Вх-2026/${runTag}-2`,
        regSeq: 2,
        sentAt: null,
        theirDate: new Date('2026-10-26T00:00:00.000Z'),
      },
    });
    const l3 = await prisma.letter.create({
      data: {
        ...common,
        subject: `Письмо без даты ${runTag}`,
        regNumber: `Вх-2026/${runTag}-3`,
        regSeq: 3,
        sentAt: null,
        theirDate: null,
      },
    });
    w.cleanupIds.letters.push(l1.id, l2.id, l3.id);

    const sentGroup = JSON.stringify({ field: 'sentAt' });
    const res = await w.fx.api(
      w.alice,
      'GET',
      `/letters?projectId=${projectId}&limit=50&group=${encodeURIComponent(sentGroup)}`,
    );
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { groups: { key: string | null; count: number }[] };
    expect(body.groups.map((g) => ({ key: g.key, count: g.count }))).toEqual([
      { key: '2026-10-26', count: 2 },
      { key: null, count: 1 },
    ]);
  });
});
