import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permission } from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * CI-страж детекции N+1 SQL-запросов (#1432):
 * перехватывает реальные запросы `pg.Client.prototype.query` на живой БД и проверяет
 * два инварианта на ключевых списках портала (`/tasks`, `/letters`, `/projects`,
 * `/chat/conversations`, `/search`):
 * 1) число SQL-запросов укладывается в жёсткий бюджет;
 * 2) при увеличении числа возвращаемых записей (`limit=3` → `limit=10`) число SQL-запросов
 *    не растёт линейно (защита O(1) против N+1 регрессий).
 */
async function countPgQueries<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; count: number; queries: string[] }> {
  const queries: string[] = [];
  const original = pg.Client.prototype.query;

  // Патчим прототип pg.Client на время одного HTTP-вызова и гарантированно восстанавливаем в finally.
  pg.Client.prototype.query = function patchedQuery(this: pg.Client, ...args: unknown[]): unknown {
    const first = args[0];
    const sql =
      typeof first === 'string'
        ? first
        : first && typeof first === 'object' && 'text' in first
          ? String((first as { text: unknown }).text)
          : '';
    // Отсеиваем фоновые служебные опросы outbox/pg_catalog, если они случайно совпали по времени.
    const normalized = sql.trim();
    if (
      normalized.length > 0 &&
      !normalized.includes('FROM "events"') &&
      !normalized.includes('FROM events') &&
      !normalized.includes('event_deliveries') &&
      !normalized.startsWith('BEGIN') &&
      !normalized.startsWith('COMMIT') &&
      !normalized.startsWith('ROLLBACK')
    ) {
      queries.push(normalized.slice(0, 140));
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof pg.Client.prototype.query;

  try {
    const result = await fn();
    return { result, count: queries.length, queries };
  } finally {
    pg.Client.prototype.query = original;
  }
}

describe.skipIf(!process.env.DATABASE_URL)('N+1 SQL Query Count Gate (#1432)', () => {
  let fx: ChatTestFixture<'alice' | 'bob'>;
  let alice: ChatUser;
  let bob: ChatUser;
  const createdProjectIds: string[] = [];
  const createdTaskIds: string[] = [];
  const createdLetterIds: string[] = [];
  const createdConvIds: string[] = [];

  beforeAll(async () => {
    fx = await setupChatFixture(['alice', 'bob']);
    for (const flag of ['projects', 'tasks', 'chat', 'correspondence', 'notifications']) {
      await fx.prisma.featureFlag.upsert({
        where: { key: flag },
        update: { enabled: true },
        create: { key: flag, enabled: true },
      });
    }

    const tokens = fx.app.get(TokenService);
    const mint = async (u: ChatUser, permissions: Permission[]): Promise<ChatUser> => ({
      ...u,
      token: await tokens.signAccessToken(
        { id: u.id, email: u.email, displayName: u.displayName, permissions },
        'perf-gate-session',
      ),
    });

    alice = await mint(fx.users.alice, [
      Permission.PROJECT_CREATE,
      Permission.TASK_CREATE,
      Permission.CORRESPONDENCE_REGISTER,
      Permission.CORRESPONDENCE_RESOLVE,
      Permission.CRM_CREATE,
    ]);
    bob = await mint(fx.users.bob, [Permission.TASK_CREATE]);

    // Сидируем 6 проектов, 10 задач, 10 бесед с сообщениями и 10 писем для проверки O(1) против N+1.
    const typesRes = await fx.api(alice, 'GET', '/projects/types');
    expect(typesRes.status).toBe(200);
    const typesBody = (await typesRes.json()) as
      { items?: { id: string; code?: string }[] } | { id: string; code?: string }[];
    const typesList = Array.isArray(typesBody) ? typesBody : (typesBody.items ?? []);
    const projectTypeId = (typesList.find((t) => t.code === 'project-topic') ?? typesList[0])!.id;

    for (let i = 0; i < 6; i += 1) {
      const pRes = await fx.api(alice, 'POST', '/projects', {
        body: {
          typeId: projectTypeId,
          name: `NodusBudget Проект ${i}`,
          code: `NB-${fx.runId}-${i}`,
          managerId: alice.id,
        },
        key: `nb-p-${fx.runId}-${i}`,
      });
      expect(pRes.status).toBe(201);
      const p = (await pRes.json()) as { id: string };
      createdProjectIds.push(p.id);
    }

    for (let i = 0; i < 10; i += 1) {
      const tRes = await fx.api(alice, 'POST', '/tasks', {
        body: {
          title: `NodusBudget Задача ${i}`,
          assigneeId: bob.id,
          projectId: createdProjectIds[i % createdProjectIds.length],
        },
      });
      expect(tRes.status).toBe(201);
      const t = (await tRes.json()) as { id: string };
      createdTaskIds.push(t.id);
    }

    for (let i = 0; i < 10; i += 1) {
      const cRes = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `NodusBudget Чат ${i}`, memberIds: [bob.id] },
      });
      expect(cRes.status).toBe(201);
      const c = (await cRes.json()) as { id: string };
      createdConvIds.push(c.id);
      const mRes = await fx.api(alice, 'POST', `/chat/conversations/${c.id}/messages`, {
        body: { text: `NodusBudget сообщение ${i}` },
      });
      expect(mRes.status).toBe(201);
    }

    // Создаём 10 входящих зарегистрированных писем напрямую в Prisma (без multipart S3) для замера GET /letters.
    const incomingType = await fx.prisma.processType.findUnique({
      where: { code: 'letter-incoming' },
    });
    const stage = incomingType
      ? await fx.prisma.workflowStage.findFirst({
          where: { systemState: 'active' },
        })
      : null;
    const series = await fx.prisma.numberSeries.findFirst();
    if (incomingType && stage && series) {
      const baseSeq = 800_000 + Math.floor(Math.random() * 100_000);
      const now = new Date();
      for (let i = 0; i < 10; i += 1) {
        const seq = baseSeq + i;
        const letter = await fx.prisma.letter.create({
          data: {
            direction: 'incoming',
            typeId: incomingType.id,
            workflowId: stage.workflowId,
            stageId: stage.id,
            systemState: stage.systemState,
            subject: `NodusBudget Письмо ${i}`,
            createdBy: alice.id,
            regNumber: `NB-2026/${seq}`,
            regSeriesId: series.id,
            regYear: 2026,
            regSeq: seq,
            regDate: now,
            registeredAt: now,
            registrarId: alice.id,
          },
        });
        createdLetterIds.push(letter.id);
      }
    }

    await fx.quiesce();
  }, 120_000);

  afterAll(async () => {
    if (!fx) return;
    await fx.quiesce();
    if (createdLetterIds.length > 0) {
      await fx.prisma.letter.deleteMany({ where: { id: { in: createdLetterIds } } });
    }
    if (createdTaskIds.length > 0) {
      await fx.prisma.task.deleteMany({ where: { id: { in: createdTaskIds } } });
    }
    if (createdProjectIds.length > 0) {
      await fx.prisma.conversation.deleteMany({
        where: { projectId: { in: createdProjectIds }, type: 'project_channel' },
      });
      await fx.prisma.project.deleteMany({ where: { id: { in: createdProjectIds } } });
      await fx.prisma.event.deleteMany({
        where: { aggregateType: 'project', aggregateId: { in: createdProjectIds } },
      });
    }
    if (createdConvIds.length > 0) {
      await fx.prisma.conversation.deleteMany({ where: { id: { in: createdConvIds } } });
    }
    await fx.cleanup();
  });

  it('GET /tasks держит O(1) бюджет SQL-запросов без N+1', async () => {
    await fx.api(alice, 'GET', '/tasks?limit=3'); // прогрев кэшей ролей/стадий
    const small = await countPgQueries(() => fx.api(alice, 'GET', '/tasks?limit=3'));
    const large = await countPgQueries(() => fx.api(alice, 'GET', '/tasks?limit=10'));

    expect(small.result.status).toBe(200);
    expect(large.result.status).toBe(200);
    const largeBody = (await large.result.json()) as { items: unknown[] };
    expect(largeBody.items.length).toBeGreaterThanOrEqual(10);

    expect(large.count).toBeGreaterThan(0);
    // +1 батчевый запрос `taskUnreadCounts` в `TaskDtoMapper.toListItems` (O(1) в Promise.all, #2028).
    expect(large.count).toBeLessThanOrEqual(25);
    expect(Math.abs(large.count - small.count)).toBeLessThanOrEqual(2);
  });

  it('GET /letters держит O(1) бюджет SQL-запросов без N+1', async () => {
    await fx.api(alice, 'GET', '/letters?box=incoming&limit=3');
    const small = await countPgQueries(() => fx.api(alice, 'GET', '/letters?box=incoming&limit=3'));
    const large = await countPgQueries(() =>
      fx.api(alice, 'GET', '/letters?box=incoming&limit=10'),
    );

    expect(small.result.status).toBe(200);
    expect(large.result.status).toBe(200);
    const largeBody = (await large.result.json()) as { items: unknown[] };
    expect(largeBody.items.length).toBeGreaterThanOrEqual(10);

    expect(large.count).toBeGreaterThan(0);
    expect(large.count).toBeLessThanOrEqual(34);
    expect(Math.abs(large.count - small.count)).toBeLessThanOrEqual(2);
  });

  it('GET /projects держит O(1) бюджет SQL-запросов без N+1', async () => {
    await fx.api(alice, 'GET', '/projects?limit=2');
    const small = await countPgQueries(() => fx.api(alice, 'GET', '/projects?limit=2'));
    const large = await countPgQueries(() => fx.api(alice, 'GET', '/projects?limit=6'));

    expect(small.result.status).toBe(200);
    expect(large.result.status).toBe(200);
    const largeBody = (await large.result.json()) as { items: unknown[] };
    expect(largeBody.items.length).toBeGreaterThanOrEqual(6);

    expect(large.count).toBeGreaterThan(0);
    expect(large.count).toBeLessThanOrEqual(30);
    expect(Math.abs(large.count - small.count)).toBeLessThanOrEqual(2);
  });

  it('GET /chat/conversations держит O(1) бюджет SQL-запросов без N+1', async () => {
    await fx.api(alice, 'GET', '/chat/conversations?limit=3');
    const small = await countPgQueries(() => fx.api(alice, 'GET', '/chat/conversations?limit=3'));
    const large = await countPgQueries(() => fx.api(alice, 'GET', '/chat/conversations?limit=10'));

    expect(small.result.status).toBe(200);
    expect(large.result.status).toBe(200);
    const largeBody = (await large.result.json()) as { items: unknown[] };
    expect(largeBody.items.length).toBeGreaterThanOrEqual(10);

    expect(large.count).toBeGreaterThan(0);
    expect(large.count).toBeLessThanOrEqual(14);
    expect(Math.abs(large.count - small.count)).toBeLessThanOrEqual(2);
  });

  it('GET /search (instant) укладывается в бюджет SQL-запросов', async () => {
    await fx.api(alice, 'GET', '/search?q=NodusBudget&mode=instant&limit=10');
    const measured = await countPgQueries(() =>
      fx.api(alice, 'GET', '/search?q=NodusBudget&mode=instant&limit=10'),
    );
    expect(measured.result.status).toBe(200);
    expect(measured.count).toBeGreaterThan(0);
    expect(measured.count).toBeLessThanOrEqual(28);
  });

  it('POST /observability/rum принимает валидные метрики (204), режет невалидные (400) и анонимов (401)', async () => {
    const okRes = await fx.api(alice, 'POST', '/observability/rum', {
      body: {
        metrics: [
          {
            name: 'INP',
            value: 240,
            rating: 'needs-improvement',
            route: '/tasks/:id',
            target: 'button#save',
          },
        ],
      },
    });
    expect(okRes.status).toBe(204);

    const badRes = await fx.api(alice, 'POST', '/observability/rum', {
      body: {
        metrics: [{ name: 'INP', value: 240, rating: 'poor', route: '/search?q=secret' }],
      },
    });
    expect(badRes.status).toBe(400);

    const anonRes = await fetch(`${fx.baseUrl}/observability/rum`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        metrics: [{ name: 'INP', value: 240, rating: 'poor', route: '/tasks' }],
      }),
    });
    expect(anonRes.status).toBe(401);
  });
});
