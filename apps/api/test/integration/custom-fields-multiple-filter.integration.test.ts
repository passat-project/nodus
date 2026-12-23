import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  apiErrorResponseSchema,
  customFieldFilterPreviewResponseSchema,
  ErrorCode,
  taskDetailSchema,
} from '@nodus/contracts';

import { setupCustomFieldsFixture, type CustomFieldsFixture } from './custom-fields-fixtures.js';

/**
 * Интеграционный тест #1748 (множественные ссылочные атрибуты) и #1749 (встроенный
 * `settings.filterTree` и `POST /custom-fields/filter-preview`) на живом PostgreSQL.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'custom fields: множественность 9 типов и filterTree (integration, #1748/#1749)',
  () => {
    let cf: CustomFieldsFixture;
    const projectIds: string[] = [];

    beforeAll(async () => {
      cf = await setupCustomFieldsFixture();
    }, 120_000);

    afterAll(async () => {
      if (cf && projectIds.length > 0) {
        await cf.fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
      }
      await cf?.cleanup();
    });

    it('множественный project + filterTree + filter-preview + preservedIds + 409 при сужении', async () => {
      const { fx, admin, fieldAdmin } = cf;
      const projectType = await fx.prisma.projectType.findFirstOrThrow({
        where: { archivedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      const initialStage = await fx.prisma.workflowStage.findFirstOrThrow({
        where: { workflowId: projectType.workflowId, archivedAt: null },
        orderBy: { sortOrder: 'asc' },
      });

      const createProj = async (
        name: string,
        opts: { visibility?: 'open' | 'secret'; archived?: boolean; managerId?: string } = {},
      ): Promise<string> => {
        const row = await fx.prisma.project.create({
          data: {
            name: `${name} ${fx.runId}`,
            typeId: projectType.id,
            workflowId: projectType.workflowId,
            stageId: initialStage.id,
            visibility: opts.visibility ?? 'open',
            status: opts.archived ? 'archived' : 'active',
            archivedAt: opts.archived ? new Date() : null,
            managerId: opts.managerId ?? admin.id,
            creatorId: opts.managerId ?? admin.id,
            participants: {
              create: {
                userId: opts.managerId ?? admin.id,
                source: 'manager',
              },
            },
          },
        });
        projectIds.push(row.id);
        return row.id;
      };

      const pActive1 = await createProj('Активный 1');
      const pActive2 = await createProj('Активный 2');
      const pArchived = await createProj('Архивный', { archived: true });
      const pSecret = await createProj('Секретный', { visibility: 'secret', managerId: admin.id });

      const filterTree = {
        kind: 'group' as const,
        logic: 'and' as const,
        items: [
          { kind: 'rule' as const, field: 'name', op: 'contains' as const, value: fx.runId },
          { kind: 'rule' as const, field: 'archived', op: 'eq' as const, value: false },
        ],
      };

      // 1. Предпросмотр `POST /custom-fields/filter-preview` поверх прав доступа (I8):
      // fieldAdmin (bob) НЕ видит секретный проект admin (alice) и не видит архивный.
      const previewBob = await fx.api(fieldAdmin, 'POST', '/custom-fields/filter-preview', {
        body: { type: 'project', filterTree },
      });
      expect(previewBob.status, await previewBob.clone().text()).toBe(200);
      const bobData = customFieldFilterPreviewResponseSchema.parse(await previewBob.json());
      expect(bobData.count).toBe(2);
      expect(bobData.hasDynamicActor).toBe(false);
      expect(bobData.warnings).toEqual([]);

      // 2. Создаём множественный атрибут «Активные проекты».
      const field = await cf.createField({
        type: 'project',
        name: `Активные проекты ${fx.runId}`,
        settings: { multiple: true, filterTree },
      });

      // 3. Пишем 2 активных проекта в задачу и проверяем гидратацию `customFieldRefs`.
      const taskId = await cf.createTask(`Переработка ${fx.runId}`);
      const okPatch = await fx.api(admin, 'PATCH', `/tasks/${taskId}`, {
        body: { customFields: { [field.id]: [pActive1, pActive2] } },
        key: `it-mf-ok-${fx.runId}`,
      });
      expect(okPatch.status, await okPatch.clone().text()).toBe(200);
      const getTask = await fx.api(admin, 'GET', `/tasks/${taskId}`);
      expect(getTask.status, await getTask.clone().text()).toBe(200);
      const detail = taskDetailSchema.parse(await getTask.json());
      expect(detail.customFields[field.id]).toEqual([pActive1, pActive2]);
      expect(detail.customFieldRefs.filter((r) => r.kind === 'project')).toHaveLength(2);

      // 4. Попытка выбрать новый архивный проект отклоняется 422 filter_mismatch.
      const taskId2 = await cf.createTask(`Переработка 2 ${fx.runId}`);
      const badPatch = await fx.api(admin, 'PATCH', `/tasks/${taskId2}`, {
        body: { customFields: { [field.id]: [pArchived] } },
        key: `it-mf-bad-${fx.runId}`,
      });
      expect(badPatch.status).toBe(422);
      const badErr = apiErrorResponseSchema.parse(await badPatch.json());
      expect(badErr.code).toBe(ErrorCode.CUSTOM_FIELD_VALUE_INVALID);

      // 5. Архивация уже сохранённого pActive1 НЕ мешает обновить задачу (preservedIds).
      await fx.prisma.project.update({
        where: { id: pActive1 },
        data: { status: 'archived', archivedAt: new Date() },
      });
      const keepArchivedPatch = await fx.api(admin, 'PATCH', `/tasks/${taskId}`, {
        body: { customFields: { [field.id]: [pActive1, pActive2, pSecret] } },
        key: `it-mf-keep-${fx.runId}`,
      });
      expect(keepArchivedPatch.status, await keepArchivedPatch.clone().text()).toBe(200);

      // 6. Попытка сузить `multiple: true → false`, пока в задаче > 1 проекта → 409 CUSTOM_FIELD_MULTIPLE_IN_USE.
      const narrowDenied = await fx.api(admin, 'PATCH', `/custom-fields/definitions/${field.id}`, {
        body: { settings: { multiple: false, filterTree } },
        key: `it-mf-narrow-deny-${fx.runId}`,
      });
      expect(narrowDenied.status).toBe(409);
      const narrowErr = apiErrorResponseSchema.parse(await narrowDenied.json());
      expect(narrowErr.code).toBe(ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE);
      expect(narrowErr.details).toMatchObject({ count: 1 });

      // 7. Сокращаем значение до 1 проекта → сужение `multiple: false` проходит с 200.
      const reducePatch = await fx.api(admin, 'PATCH', `/tasks/${taskId}`, {
        body: { customFields: { [field.id]: [pActive2] } },
        key: `it-mf-reduce-${fx.runId}`,
      });
      expect(reducePatch.status).toBe(200);

      const narrowOk = await fx.api(admin, 'PATCH', `/custom-fields/definitions/${field.id}`, {
        body: { settings: { multiple: false, filterTree } },
        key: `it-mf-narrow-ok-${fx.runId}`,
      });
      expect(narrowOk.status, await narrowOk.clone().text()).toBe(200);

      // 8. После сужения `multiple: true → false` значение `[pActive2]` атомарно нормализовалось в скаляр `pActive2`.
      const getAfterNarrow = await fx.api(admin, 'GET', `/tasks/${taskId}`);
      expect(getAfterNarrow.status, await getAfterNarrow.clone().text()).toBe(200);
      const detailAfterNarrow = taskDetailSchema.parse(await getAfterNarrow.json());
      expect(detailAfterNarrow.customFields[field.id]).toBe(pActive2);
    });
  },
);
