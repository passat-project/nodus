import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  Permission,
  taskAttachmentSchema,
  taskDetailSchema,
  taskListItemSchema,
} from '@nodus/contracts';

import { FILE_STORAGE } from '../../src/core/ports/file-storage.port.js';
import type { FileStorageProvider } from '../../src/modules/files/file-storage.provider.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Интеграционный тест «Файлы задачи» (#495, I-TF1..I-TF6):
 * - загрузка при создании (`source='create'`) без системной строки в чате;
 * - пакетная загрузка из карточки (`source='card'` + `batchId`) → 1 тихая строка в чате;
 * - матрица прав I8 (постановщик / соисполнитель / наблюдатель 403 / чужой 404);
 * - удаление в 30-дневную корзину + гидрация `url: null` в старой строке чата;
 * - лимит 20 файлов + конкурентная гонка на 20-м слоте (ровно один 201, второй 409);
 * - закрытая задача (`systemState === 'closed'`) → `409 TASK_CLOSED_ATTACHMENTS` на POST и DELETE.
 */
describe.skipIf(!process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY)(
  'task-attachments (integration, #495)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob' | 'carol' | 'dave'>;
    /** Постановщик */
    let alice: ChatUser;
    /** Соисполнитель */
    let bob: ChatUser;
    /** Наблюдатель */
    let carol: ChatUser;
    /** Посторонний пользователь без доступа к задаче */
    let dave: ChatUser;

    const taskIds: string[] = [];
    const createdFileIds: string[] = [];
    let reqSeq = 0;

    /** Загрузка одного вложения задачи через multipart/form-data. */
    async function uploadFile(
      user: ChatUser,
      taskId: string,
      opts: {
        name: string;
        mime?: string;
        bytes?: Buffer;
        source?: 'create' | 'card';
        batchId?: string;
      },
    ): Promise<Response> {
      const fd = new FormData();
      if (opts.source) fd.append('source', opts.source);
      if (opts.batchId) fd.append('batchId', opts.batchId);
      const data = opts.bytes ?? Buffer.from(`sample-${opts.name}-${++reqSeq}`, 'utf8');
      fd.append('file', new Blob([data], { type: opts.mime ?? 'application/pdf' }), opts.name);
      return fetch(`${fx.baseUrl}/tasks/${taskId}/attachments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${user.token}`,
          'idempotency-key': `it-tf-${fx.runId}-${++reqSeq}`,
        },
        body: fd,
      });
    }

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob', 'carol', 'dave']);
      await fx.prisma.featureFlag.upsert({
        where: { key: 'tasks' },
        update: { enabled: true },
        create: { key: 'tasks', enabled: true },
      });
      const tokens = fx.app.get(TokenService);
      const withCreate = async (u: ChatUser): Promise<ChatUser> => ({
        ...u,
        token: await tokens.signAccessToken(
          {
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            permissions: [Permission.TASK_CREATE],
          },
          'integration-test-session',
        ),
      });
      alice = await withCreate(fx.users.alice);
      bob = await withCreate(fx.users.bob);
      carol = await withCreate(fx.users.carol);
      dave = await withCreate(fx.users.dave);
    }, 120_000);

    afterAll(async () => {
      if (!fx) return;
      try {
        await fx.quiesce();
        if (taskIds.length > 0) {
          await fx.prisma.taskAttachment.deleteMany({ where: { taskId: { in: taskIds } } });
          await fx.prisma.task.deleteMany({ where: { id: { in: taskIds } } });
        }
        const storage = fx.app.get<FileStorageProvider>(FILE_STORAGE);
        const allFiles = await fx.prisma.fileObject.findMany({
          where: { ownerId: { in: [alice.id, bob.id, carol.id, dave.id] } },
          select: { id: true },
        });
        const ids = [...new Set([...createdFileIds, ...allFiles.map((f) => f.id)])];
        if (ids.length > 0) {
          await storage.remove(ids).catch(() => undefined);
        }
      } finally {
        await fx.cleanup();
      }
    });

    it('полный жизненный цикл: create (молчит чат) → card-пачка (1 тихая строка) → права → удаление + гидрация', async () => {
      const createRes = await fx.api(alice, 'POST', '/tasks', {
        body: {
          title: `Файлы задачи ${fx.runId}`,
          assigneeId: alice.id,
          coexecutorIds: [bob.id],
          observerIds: [carol.id],
        },
        key: `it-tf-task-${fx.runId}`,
      });
      expect(createRes.status).toBe(201);
      const task = taskListItemSchema.parse(await createRes.json());
      taskIds.push(task.id);

      // 1. Загрузка при создании (`source='create'`): чат молчит.
      const upCreate = await uploadFile(alice, task.id, {
        name: 'чертеж-01.pdf',
        source: 'create',
      });
      expect(upCreate.status).toBe(201);
      const attCreate = taskAttachmentSchema.parse(await upCreate.json());
      createdFileIds.push(attCreate.fileId);

      await fx.quiesce();
      const convRes0 = await fx.api(alice, 'GET', `/chat/conversations/by-task/${task.id}`);
      expect(convRes0.status).toBe(200);
      const conv = (await convRes0.json()) as { id: string };
      const msgs0 = (await (
        await fx.api(alice, 'GET', `/chat/conversations/${conv.id}/messages?limit=20`)
      ).json()) as { items: Array<{ block?: { event?: string } }> };
      expect(msgs0.items.filter((m) => m.block?.event === 'task_files_changed')).toHaveLength(0);

      // 2. Пакетная загрузка из карточки (`source='card'` + общий `batchId`) → 1 тихая строка.
      const batchId = '11111111-2222-4333-8444-555555555555';
      const upCard1 = await uploadFile(alice, task.id, {
        name: 'смета.xlsx',
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        source: 'card',
        batchId,
      });
      const upCard2 = await uploadFile(alice, task.id, {
        name: 'пз.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        source: 'card',
        batchId,
      });
      expect(upCard1.status).toBe(201);
      expect(upCard2.status).toBe(201);
      const attCard1 = taskAttachmentSchema.parse(await upCard1.json());
      const attCard2 = taskAttachmentSchema.parse(await upCard2.json());
      createdFileIds.push(attCard1.fileId, attCard2.fileId);

      await fx.quiesce();
      const msgs1 = (await (
        await fx.api(alice, 'GET', `/chat/conversations/${conv.id}/messages?limit=20`)
      ).json()) as {
        items: Array<{
          block?: {
            event?: string;
            action?: string;
            files?: Array<{ fileId: string; url?: string | null }>;
          };
        }>;
      };
      const addedRows = msgs1.items.filter(
        (m) => m.block?.event === 'task_files_changed' && m.block?.action === 'added',
      );
      expect(addedRows).toHaveLength(1);
      expect(addedRows[0]!.block!.files).toHaveLength(2);
      expect(addedRows[0]!.block!.files!.every((f) => typeof f.url === 'string')).toBe(true);

      // 3. Права: наблюдатель (carol) → 403; посторонний (dave) → 404; соисполнитель (bob) → свой файл да, чужой 403.
      const carolDetail = taskDetailSchema.parse(
        await (await fx.api(carol, 'GET', `/tasks/${task.id}`)).json(),
      );
      expect(carolDetail.access.canUploadAttachments).toBe(false);
      expect(carolDetail.access.canDeleteAnyAttachment).toBe(false);
      expect((await uploadFile(carol, task.id, { name: 'no.pdf', source: 'card' })).status).toBe(
        403,
      );
      expect(
        (await fx.api(carol, 'DELETE', `/tasks/${task.id}/attachments/${attCard1.id}`)).status,
      ).toBe(403);
      expect((await uploadFile(dave, task.id, { name: 'hidden.pdf', source: 'card' })).status).toBe(
        404,
      );

      const bobUp = await uploadFile(bob, task.id, {
        name: 'от-соисполнителя.pdf',
        source: 'card',
      });
      expect(bobUp.status).toBe(201);
      const bobAtt = taskAttachmentSchema.parse(await bobUp.json());
      createdFileIds.push(bobAtt.fileId);
      // Соисполнитель не может удалить чужой файл, но может удалить свой.
      expect(
        (await fx.api(bob, 'DELETE', `/tasks/${task.id}/attachments/${attCard1.id}`)).status,
      ).toBe(403);
      expect(
        (await fx.api(bob, 'DELETE', `/tasks/${task.id}/attachments/${bobAtt.id}`)).status,
      ).toBe(204);

      // 4. Постановщик удаляет attCard2 → 204, корзина (deletedAt != null), гидрация url: null в старой строке чата.
      const delRes = await fx.api(alice, 'DELETE', `/tasks/${task.id}/attachments/${attCard2.id}`);
      expect(delRes.status).toBe(204);

      const trashedFile = await fx.prisma.fileObject.findUnique({ where: { id: attCard2.fileId } });
      expect(trashedFile?.deletedAt).not.toBeNull();

      await fx.quiesce();
      const msgs2 = (await (
        await fx.api(alice, 'GET', `/chat/conversations/${conv.id}/messages?limit=20`)
      ).json()) as {
        items: Array<{
          block?: {
            event?: string;
            action?: string;
            files?: Array<{ fileId: string; url?: string | null }>;
          };
        }>;
      };
      const addedAfterDel = msgs2.items.find(
        (m) => m.block?.event === 'task_files_changed' && m.block?.action === 'added',
      );
      const removedRef = addedAfterDel?.block?.files?.find((f) => f.fileId === attCard2.fileId);
      const aliveRef = addedAfterDel?.block?.files?.find((f) => f.fileId === attCard1.fileId);
      expect(removedRef?.url).toBeNull();
      expect(typeof aliveRef?.url).toBe('string');
    });

    it('лимит 20 файлов + гонка на 20-м слоте (один 201, второй 409) и закрытая задача (409)', async () => {
      const createRes = await fx.api(alice, 'POST', '/tasks', {
        body: { title: `Гонка и закрытие ${fx.runId}`, assigneeId: alice.id },
        key: `it-tf-race-${fx.runId}`,
      });
      expect(createRes.status).toBe(201);
      const task = taskListItemSchema.parse(await createRes.json());
      taskIds.push(task.id);

      // Загружаем 19 файлов.
      const uploadedAttIds: string[] = [];
      for (let i = 1; i <= 19; i++) {
        const res = await uploadFile(alice, task.id, {
          name: `file-${i}.pdf`,
          source: 'create',
        });
        expect(res.status).toBe(201);
        const parsed = taskAttachmentSchema.parse(await res.json());
        createdFileIds.push(parsed.fileId);
        uploadedAttIds.push(parsed.id);
      }

      // 2 параллельных запроса на последний 20-й слот: ровно один 201, второй 409 TASK_ATTACHMENT_LIMIT.
      const [r1, r2] = await Promise.all([
        uploadFile(alice, task.id, { name: 'race-a.pdf', source: 'create' }),
        uploadFile(alice, task.id, { name: 'race-b.pdf', source: 'create' }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const errRes = r1.status === 409 ? r1 : r2;
      const errBody = (await errRes.json()) as { code: string };
      expect(errBody.code).toBe(ErrorCode.TASK_ATTACHMENT_LIMIT);

      const countInDb = await fx.prisma.taskAttachment.count({ where: { taskId: task.id } });
      expect(countInDb).toBe(20);

      // Переводим задачу в финальную (закрытую) стадию — POST и DELETE возвращают 409 TASK_CLOSED_ATTACHMENTS.
      const dbTask = await fx.prisma.task.findUniqueOrThrow({
        where: { id: task.id },
        select: { workflowId: true },
      });
      const closedStage = await fx.prisma.workflowStage.findFirstOrThrow({
        where: { workflowId: dbTask.workflowId, systemState: 'closed' },
      });
      await fx.prisma.task.update({
        where: { id: task.id },
        data: { stageId: closedStage.id, systemState: 'closed', completedAt: new Date() },
      });

      const closedDetail = taskDetailSchema.parse(
        await (await fx.api(alice, 'GET', `/tasks/${task.id}`)).json(),
      );
      expect(closedDetail.access.canUploadAttachments).toBe(false);
      expect(closedDetail.access.canDeleteAnyAttachment).toBe(false);

      const closedPost = await uploadFile(alice, task.id, { name: 'late.pdf', source: 'card' });
      expect(closedPost.status).toBe(409);
      expect(((await closedPost.json()) as { code: string }).code).toBe(
        ErrorCode.TASK_CLOSED_ATTACHMENTS,
      );

      const closedDel = await fx.api(
        alice,
        'DELETE',
        `/tasks/${task.id}/attachments/${uploadedAttIds[0]}`,
      );
      expect(closedDel.status).toBe(409);
      expect(((await closedDel.json()) as { code: string }).code).toBe(
        ErrorCode.TASK_CLOSED_ATTACHMENTS,
      );
    });
  },
);
