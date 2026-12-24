/* eslint-disable max-lines, nodus-internal/max-lines-warn -- единая сцена поиска (#952, #1395): индексация провайдерами, golden-матрица видимости и выдача на общей фикстуре */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Permission,
  SEARCH_LIMITS,
  SYSTEM_FIELD_IDS,
  searchRequestSchema,
  type AuthUser,
  type SearchRequest,
  type SearchResponse,
} from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import { SearchService } from '../../src/modules/search/search.service.js';
import { canViewLetter } from '../../src/modules/correspondence/access/letter-access.js';
import { visibleTasksWhere, type Viewer } from '../../src/modules/tasks/access/task-visibility.js';
import {
  TASK_VIEWER_READER,
  type TaskViewerReader,
} from '../../src/modules/tasks/ports/task-viewer.port.js';
import { ensureTestDatabase } from './test-db.js';
import {
  assertSearchAnalyticsRecorded,
  assertSearchUsesTsvGinIndex,
  runSearchAttachmentsScenario,
} from './search-attachments.integration.helper.js';
import { runSearchDotTokensScenario } from './search-dot-tokens.integration.helper.js';
import { runSearchEntityMentionsScenario } from './search-entity-mentions.integration.helper.js';
import { PROJECT_READER } from '../../src/modules/projects/ports/project-reader.port.js';
import type { ProjectReaderProvider } from '../../src/modules/projects/ports/project-reader.provider.js';
import { runSearchRankingFilesScenario } from './search-ranking-files.integration.helper.js';

/**
 * Интеграционный контур поиска (#952, P2): реальные PostgreSQL и граф
 * приложения, индексация через провайдеры источников, выдача — через
 * `SearchService`. Golden-матрица видимости сверяет SQL-формулы с
 * каноническими функциями модулей (`visibleTasksWhere`, `canViewLetter`) на
 * одном и том же наборе строк — дрейф формулы видимости валит тест.
 */
const RUN = randomUUID().slice(0, 8);
const WORD = `маркер${RUN}`;

interface FixtureUser extends AuthUser {
  id: string;
}

describe('Поиск по порталу (#952, P2)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let search: SearchService;
  let index: SearchIndexService;
  let flags: FeatureFlagService;

  let alice: FixtureUser;
  let bob: FixtureUser;
  let carol: FixtureUser;
  let dave: FixtureUser;
  let taskOpenNumber = 0;

  const ids = {
    department: randomUUID(),
    position: randomUUID(),
    projectType: randomUUID(),
    openProject: randomUUID(),
    secretProject: randomUUID(),
    taskOpen: randomUUID(),
    taskConfidential: randomUUID(),
    taskSecret: randomUUID(),
    taskPercent: randomUUID(),
    taskUnderscore: randomUUID(),
    letterConfidential: randomUUID(),
    letterUnregistered: randomUUID(),
    conversation: randomUUID(),
    message: randomUUID(),
  };

  const letterIds = {
    confidential: ids.letterConfidential,
    unregistered: ids.letterUnregistered,
  };

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    search = module.get(SearchService);
    index = module.get(SearchIndexService);
    flags = module.get(FeatureFlagService);
    for (const flag of ['tasks', 'projects', 'correspondence', 'chat', 'crm', 'kb']) {
      await flags.setEnabled(flag, true);
    }

    const mkUser = async (displayName: string, extra: Record<string, unknown> = {}) =>
      prisma.user.create({
        data: {
          email: `search-it-${RUN}-${displayName.toLowerCase()}@example.test`,
          passwordHash: 'x',
          lastName: displayName,
          firstName: 'Тест',
          displayName: `${displayName} ${RUN}`,
          ...extra,
        },
        select: { id: true, email: true, displayName: true },
      });
    const [a, b, c, d] = await Promise.all([
      mkUser('Alice'),
      mkUser('Bob'),
      mkUser('Carol'),
      mkUser('Dave'),
    ]);
    // Bob подчинён Alice (ветка «руководитель по оргструктуре»).
    await prisma.user.update({ where: { id: b.id }, data: { managerId: a.id } });
    await prisma.department.create({
      data: { id: ids.department, name: `Канцелярия ${RUN}` },
    });
    await prisma.position.create({
      data: { id: ids.position, name: `Секретарь ${RUN}` },
    });
    await prisma.user.update({
      where: { id: c.id },
      data: { departmentId: ids.department, positionId: ids.position },
    });
    await prisma.user.update({ where: { id: d.id }, data: { status: 'deactivated' } });

    const actor = (
      u: { id: string; email: string; displayName: string },
      permissions: string[] = [],
    ): FixtureUser => ({ ...u, permissions });
    alice = actor(a, [Permission.TASK_VIEW_ALL, Permission.CORRESPONDENCE_REGISTER]);
    bob = actor(b);
    carol = actor(c, [Permission.DIRECTORY_READ]);
    dave = actor(d, [Permission.DIRECTORY_READ]);

    await prisma.projectType.create({
      data: {
        id: ids.projectType,
        name: `Тип ${RUN}`,
        workflowId: '51000000-0000-4000-8000-000000000001',
      },
    });
    await prisma.project.create({
      data: {
        id: ids.openProject,
        name: `Открытый проект ${RUN}`,
        description: 'Объект строительства',
        typeId: ids.projectType,
        workflowId: '51000000-0000-4000-8000-000000000001',
        stageId: '51000000-0000-4000-8100-000000000001',
        managerId: alice.id,
        creatorId: alice.id,
        visibility: 'open',
      },
    });
    await prisma.project.create({
      data: {
        id: ids.secretProject,
        name: `Секретный проект ${RUN}`,
        typeId: ids.projectType,
        workflowId: '51000000-0000-4000-8000-000000000001',
        stageId: '51000000-0000-4000-8100-000000000001',
        managerId: bob.id,
        creatorId: bob.id,
        visibility: 'secret',
      },
    });
    await prisma.projectParticipant.create({
      data: { projectId: ids.secretProject, userId: bob.id, source: 'manager' },
    });

    const taskBase = {
      typeId: randomUUID(),
      workflowId: randomUUID(),
      stageId: randomUUID(),
      systemState: 'open',
      stageOrder: 'a0',
      title: `Задача ${WORD}`,
    };
    const openTask = await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.taskOpen,
        description: 'Описание закупки труб',
        creatorId: alice.id,
        assigneeId: bob.id,
        projectId: ids.openProject,
      },
    });
    taskOpenNumber = openTask.number;
    await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.taskConfidential,
        title: `Конфиденциальная ${WORD}`,
        creatorId: bob.id,
        assigneeId: bob.id,
        confidential: true,
      },
    });
    await prisma.taskParticipant.create({
      data: { taskId: ids.taskConfidential, userId: carol.id, role: 'observer' },
    });
    await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.taskSecret,
        title: `Секретная ${WORD}`,
        creatorId: bob.id,
        assigneeId: bob.id,
        projectId: ids.secretProject,
      },
    });
    // F1-фикстуры: `%`/`_` в запросе — литералы (LIKE-экранирование в точной
    // ноге и title_hit); без ESCAPE эти строки находились только FTS-ногой.
    await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.taskPercent,
        title: `Скидка 100% на материалы ${RUN}`,
        creatorId: alice.id,
        assigneeId: alice.id,
      },
    });
    await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.taskUnderscore,
        title: `Смета лист_1 ${RUN}`,
        creatorId: alice.id,
        assigneeId: alice.id,
      },
    });

    const letterBase = {
      typeId: randomUUID(),
      workflowId: randomUUID(),
      stageId: randomUUID(),
      systemState: 'open',
      direction: 'incoming',
      createdBy: alice.id,
      subject: `Поставка металлопроката ${RUN}`,
    };
    await prisma.letter.create({
      data: {
        ...letterBase,
        id: ids.letterConfidential,
        regNumber: `Вх-2026/${RUN}`,
        regSeriesId: randomUUID(),
        regYear: 2026,
        regSeq: 1000 + Math.floor(Math.random() * 1000),
        regDate: new Date(),
        registeredAt: new Date(),
        registrarId: alice.id,
        addresseeId: bob.id,
        confidential: true,
      },
    });
    await prisma.letterParticipant.create({
      data: { letterId: ids.letterConfidential, userId: carol.id },
    });
    await prisma.letter.create({
      data: {
        ...letterBase,
        id: ids.letterUnregistered,
        subject: `Черновик металлопроката ${RUN}`,
      },
    });

    await prisma.conversation.create({
      data: {
        id: ids.conversation,
        type: 'group',
        title: `Группа ${RUN}`,
        permissions: {},
        createdBy: alice.id,
      },
    });
    await prisma.conversationMember.create({
      data: { conversationId: ids.conversation, userId: alice.id, role: 'owner', hidden: true },
    });
    await prisma.conversationMember.create({
      data: { conversationId: ids.conversation, userId: carol.id, role: 'member' },
    });
    await prisma.message.create({
      data: {
        id: ids.message,
        conversationId: ids.conversation,
        seq: 1,
        authorId: carol.id,
        clientMessageId: `ci-${RUN}`,
        text: `Согласовали фасад ${RUN}`,
      },
    });

    await index.indexIds('task', [ids.taskOpen, ids.taskConfidential, ids.taskSecret]);
    await index.indexIds('letter', [ids.letterConfidential, ids.letterUnregistered]);
    await index.indexIds('message', [ids.message]);
    await index.indexIds('project', [ids.openProject, ids.secretProject]);
    await index.indexIds('employee', [alice.id, bob.id, carol.id, dave.id]);
  }, 300_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.searchDocument.deleteMany({
      where: {
        sourceId: {
          in: [
            ids.taskOpen,
            ids.taskConfidential,
            ids.taskSecret,
            ids.letterConfidential,
            ids.letterUnregistered,
            ids.message,
            ids.openProject,
            ids.secretProject,
            alice?.id ?? randomUUID(),
            bob?.id ?? randomUUID(),
            carol?.id ?? randomUUID(),
            dave?.id ?? randomUUID(),
          ],
        },
      },
    });
    await prisma.searchQuery.deleteMany({
      where: { actorId: { in: [alice?.id ?? '', bob?.id ?? '', carol?.id ?? '', dave?.id ?? ''] } },
    });
    await prisma.message.deleteMany({ where: { id: ids.message } });
    await prisma.conversation.deleteMany({ where: { id: ids.conversation } });
    await prisma.letter.deleteMany({
      where: { id: { in: [ids.letterConfidential, ids.letterUnregistered] } },
    });
    await prisma.task.deleteMany({
      where: { id: { in: [ids.taskOpen, ids.taskConfidential, ids.taskSecret] } },
    });
    await prisma.project.deleteMany({
      where: { id: { in: [ids.openProject, ids.secretProject] } },
    });
    await prisma.projectType.deleteMany({ where: { id: ids.projectType } });
    await prisma.user.deleteMany({
      where: { id: { in: [alice?.id ?? '', bob?.id ?? '', carol?.id ?? '', dave?.id ?? ''] } },
    });
    await prisma.position.deleteMany({ where: { id: ids.position } });
    await prisma.department.deleteMany({ where: { id: ids.department } });
    await module?.close();
  }, 120_000);

  const run = async (
    user: FixtureUser,
    partial: Record<string, unknown>,
  ): Promise<SearchResponse> =>
    search.search(user, searchRequestSchema.parse(partial) as SearchRequest);

  const idsOf = (response: SearchResponse, type?: string): string[] =>
    response.items.filter((hit) => (type ? hit.type === type : true)).map((hit) => hit.id);

  /** Golden-оракул задач — каноническое `visibleTasksWhere` модуля tasks. */
  const visibleTaskIds = async (user: FixtureUser): Promise<Set<string>> => {
    const scope = await module.get<TaskViewerReader>(TASK_VIEWER_READER).resolve(user);
    const viewer: Viewer = {
      id: user.id,
      permissions: user.permissions,
      subordinateIds: scope.subordinateIds,
      visibleProjectIds: scope.visibleProjectIds,
      hiddenProjectIds: scope.hiddenProjectIds,
      deciderTaskIds: scope.deciderTaskIds,
      pressTaskIds: scope.pressTaskIds,
      restrictedTypeIds: scope.restrictedTypeIds,
    };
    const rows = await prisma.task.findMany({
      where: {
        AND: [
          { id: { in: [ids.taskOpen, ids.taskConfidential, ids.taskSecret] } },
          visibleTasksWhere(viewer, 'all'),
        ],
      },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  };

  it('находит задачу по слову и по номеру, номера/проект — в meta', async () => {
    const response = await run(alice, { q: WORD, types: ['task'] });
    expect(idsOf(response, 'task')).toContain(ids.taskOpen);
    const byNumber = await run(alice, { q: `ПП-${taskOpenNumber}` });
    const numbered = byNumber.items.find((item) => item.id === ids.taskOpen);
    expect(numbered?.type).toBe('task');
    if (numbered?.type === 'task') expect(numbered.meta.number).toBe(taskOpenNumber);
    const hit = response.items.find((item) => item.id === ids.taskOpen);
    expect(hit?.type).toBe('task');
    if (hit?.type === 'task') {
      expect(hit.meta.number).toBe(taskOpenNumber);
      expect(hit.meta.projectName).toContain('Открытый проект');
    }
    // Совпадение только в описании: сниппет приходит из ts_headline с
    // маркерами \u0001/\u0002 (не HTML) и причина body зафиксирована.
    const byBody = await run(alice, { q: 'закупки', types: ['task'] });
    const bodyHit = byBody.items.find((item) => item.id === ids.taskOpen);
    expect(bodyHit?.reasons).toContain('body');
    expect(bodyHit?.snippet).toContain('\u0001');
  });

  it('конфиденциальная задача: не видна руководителю/view_all, видна участнику', async () => {
    const aliceHits = idsOf(await run(alice, { q: `Конфиденциальная ${WORD}` }), 'task');
    expect(aliceHits).not.toContain(ids.taskConfidential);
    const carolHits = idsOf(await run(carol, { q: `Конфиденциальная ${WORD}` }), 'task');
    expect(carolHits).toContain(ids.taskConfidential);
  });

  it('скрытый секретный проект: участник видит, view_all — нет (golden)', async () => {
    const bobHits = idsOf(await run(bob, { q: `Секретная ${WORD}` }), 'task');
    expect(bobHits).toContain(ids.taskSecret);
    const aliceHits = idsOf(await run(alice, { q: `Секретная ${WORD}` }), 'task');
    expect(aliceHits).not.toContain(ids.taskSecret);
    for (const user of [alice, bob, carol]) {
      const response = await run(user, { q: WORD, types: ['task'], limit: 50 });
      expect(new Set(idsOf(response, 'task'))).toEqual(await visibleTaskIds(user));
    }
  });

  it('письмо: регистратор и адресат видят конфиденциальное, посторонний — нет (golden)', async () => {
    const rows = [
      {
        id: letterIds.confidential,
        registeredAt: new Date(),
        confidential: true,
        registrarId: alice.id as string | null,
        addresseeId: bob.id as string | null,
        executorId: null as string | null,
        resolverId: null as string | null,
      },
      {
        id: letterIds.unregistered,
        registeredAt: null as Date | null,
        confidential: false,
        registrarId: null as string | null,
        addresseeId: null as string | null,
        executorId: null as string | null,
        resolverId: null as string | null,
      },
    ];
    const participants = new Set([carol.id]);
    for (const user of [alice, bob, carol, dave]) {
      const response = await run(user, { q: 'металлопрокат', types: ['letter'], limit: 50 });
      const expected = rows
        .filter((row) =>
          canViewLetter(
            user,
            {
              registeredAt: row.registeredAt,
              confidential: row.confidential,
              registrarId: row.registrarId,
              addresseeId: row.addresseeId,
              executorId: row.executorId,
              resolverId: row.resolverId,
            },
            participants,
          ),
        )
        .map((row) => row.id)
        .sort();
      expect(idsOf(response, 'letter').sort()).toEqual(expected);
    }
  });

  it('сообщение: скрытая беседа находится, снятый участник — нет', async () => {
    const aliceHits = idsOf(await run(alice, { q: `фасад ${RUN}` }), 'message');
    expect(aliceHits).toContain(ids.message);
    const carolHits = idsOf(await run(carol, { q: `фасад ${RUN}` }), 'message');
    expect(carolHits).toContain(ids.message);
    await prisma.conversationMember.delete({
      where: { conversationId_userId: { conversationId: ids.conversation, userId: carol.id } },
    });
    const afterRemoval = idsOf(await run(carol, { q: `фасад ${RUN}` }), 'message');
    expect(afterRemoval).not.toContain(ids.message);
  });

  it('сотрудник: активный с правом directory.read находится, уволенный — нет', async () => {
    const hits = await run(carol, { q: `Секретарь ${RUN}`, types: ['employee'] });
    expect(idsOf(hits, 'employee')).toContain(carol.id);
    const daveHits = await run(carol, { q: `Dave ${RUN}`, types: ['employee'] });
    expect(idsOf(daveHits, 'employee')).not.toContain(dave.id);
    const noRight = await run(bob, { q: `Секретарь ${RUN}`, types: ['employee'] });
    expect(noRight.items).toHaveLength(0);
  });

  it('проект: архивный не находится, шифр и имя — в выдаче', async () => {
    const hits = await run(bob, { q: `Секретный проект ${RUN}`, types: ['project'] });
    expect(idsOf(hits, 'project')).toContain(ids.secretProject);
    await prisma.project.update({
      where: { id: ids.secretProject },
      data: { status: 'archived', archivedAt: new Date() },
    });
    await index.indexIds('project', [ids.secretProject]);
    const archived = await run(bob, { q: `Секретный проект ${RUN}`, types: ['project'] });
    expect(idsOf(archived, 'project')).not.toContain(ids.secretProject);
  });

  it('стоп-словный запрос даёт подсказку, а не пустую выдачу', async () => {
    const response = await run(alice, { q: 'и в' });
    expect(response.hint).toBe('stopwords');
    expect(response.items).toHaveLength(0);
  });

  it('период фильтрует по дате создания источника и исключает сотрудников', async () => {
    const future = await run(alice, { q: WORD, from: '2030-01-01', to: '2030-12-31' });
    expect(future.items).toHaveLength(0);
    const employees = await run(alice, { q: WORD, from: '2020-01-01' });
    expect(employees.items.some((hit) => hit.type === 'employee')).toBe(false);
  });

  it('проектный фильтр и фасеты: количества по типам, total по окну', async () => {
    const response = await run(alice, { q: WORD, projectId: ids.openProject, limit: 50 });
    expect(idsOf(response, 'task')).toEqual([ids.taskOpen]);
    expect(response.facets.types.task).toBeGreaterThan(0);
    expect(response.total).toBeGreaterThan(0);
    expect(response.total).toBeLessThanOrEqual(SEARCH_LIMITS.totalCap);
  });

  it('курсор листает без потерь и повторов', async () => {
    const first = await run(carol, { q: WORD, types: ['task'], limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await run(carol, {
      q: WORD,
      types: ['task'],
      limit: 1,
      cursor: first.nextCursor ?? undefined,
    });
    const firstIds = new Set(idsOf(first));
    expect(idsOf(second).some((id) => firstIds.has(id))).toBe(false);
  });

  it('FTS-нога использует GIN-индекс (SQL-функция инлайнится — индекс по раскрытому выражению)', () =>
    assertSearchUsesTsvGinIndex(prisma, WORD));

  it('аналитика записывается, сбой журнала не ломает выдачу', () =>
    assertSearchAnalyticsRecorded({ prisma, actor: alice, word: WORD, run }));

  it('вложения чатов (PDF/скриншот), вложения БЗ, spaceIds, изоляция прав и OCR-опечатка (#1250)', () =>
    runSearchAttachmentsScenario({ prisma, index, alice, bob, runTag: RUN, run, idsOf }));

  it('кастомные атрибуты, project_node, boostProjectId и mentionSuggestions (#1395)', () =>
    runSearchEntityMentionsScenario({
      prisma,
      index,
      search,
      alice,
      bob,
      carol,
      runTag: RUN,
      openProjectId: ids.openProject,
      secretProjectId: ids.secretProject,
      openTaskId: ids.taskOpen,
      run,
      idsOf,
    }));

  it('шифр проекта индексируется в payload.code для проекта и задач, используется partial-индекс (#1774)', async () => {
    const code = `50-23/${RUN.slice(0, 4)}.1`;
    const prefix = `50-23/${RUN.slice(0, 4)}`;
    await prisma.project.update({
      where: { id: ids.openProject },
      data: { customFields: { [SYSTEM_FIELD_IDS.projectCode]: code } },
    });
    await index.indexIds('project', [ids.openProject]);
    await index.indexByProject('task', ids.openProject);

    const indexedRows = await prisma.$queryRaw<Array<{ source_type: string; code: string | null }>>(
      Prisma.sql`
        SELECT source_type, payload->>'code' AS code
        FROM search_documents
        WHERE (source_type = 'project' AND source_id = ${ids.openProject}::uuid)
           OR (source_type = 'task' AND source_id = ${ids.taskOpen}::uuid)
      `,
    );
    expect(indexedRows).toEqual(
      expect.arrayContaining([
        { source_type: 'project', code },
        { source_type: 'task', code },
      ]),
    );

    const exact = await run(alice, { q: code });
    expect(idsOf(exact, 'project')).toContain(ids.openProject);
    expect(idsOf(exact, 'task')).toContain(ids.taskOpen);

    const byPrefix = await run(alice, { q: prefix });
    expect(idsOf(byPrefix, 'project')).toContain(ids.openProject);
    expect(idsOf(byPrefix, 'task')).toContain(ids.taskOpen);

    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRaw<{ 'QUERY PLAN': unknown }[]>(Prisma.sql`
        EXPLAIN (FORMAT JSON)
        SELECT source_type, source_id
        FROM search_documents
        WHERE payload->>'code' IS NOT NULL
          AND lower(payload->>'code') LIKE lower(${`${prefix}%`}) ESCAPE '\\'
      `);
    });
    expect(JSON.stringify(plan)).toContain('search_documents_code_lower_prefix_idx');
  });

  it('префиксный поиск по логинам, email и доменам с точкой без ложного pu:* и SQL-ошибок (#1801)', () =>
    runSearchDotTokensScenario({ prisma, index, alice, runTag: RUN, run, idsOf }));

  it('ранжирование instant (кейс «материалы»), #1833 для проектных чатов и изоляция прав сущности file', () =>
    runSearchRankingFilesScenario({
      prisma,
      index,
      alice,
      bob,
      carol,
      dave,
      openProjectId: ids.openProject,
      secretProjectId: ids.secretProject,
      secretTaskId: ids.taskSecret,
      confLetterId: ids.letterConfidential,
      runTag: RUN,
      run,
      idsOf,
      invalidateProjectScope: () =>
        module.get<ProjectReaderProvider>(PROJECT_READER).invalidateScopeCache(),
    }));

  it('SAVEPOINT в интерактивной транзакции Prisma безопасно откатывает statement_timeout (57014, #1774)', async () => {
    const recovered = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '3000ms'`);
      await tx.$executeRawUnsafe(`SAVEPOINT att_trgm_sp`);
      let timedOut = false;
      try {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '20ms'`);
        await tx.$queryRaw(Prisma.sql`SELECT pg_sleep(0.15)`);
      } catch {
        timedOut = true;
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT att_trgm_sp`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT att_trgm_sp`);
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '3000ms'`);
      }
      const after = await tx.$queryRaw<Array<{ ok: number }>>(Prisma.sql`SELECT 1::int AS ok`);
      return { timedOut, ok: after[0]?.ok };
    });
    expect(recovered).toEqual({ timedOut: true, ok: 1 });
  });
});
