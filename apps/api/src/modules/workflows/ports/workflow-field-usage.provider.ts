import { Injectable } from '@nestjs/common';
import { customFieldKey, type NumberIssuer } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  WorkflowCreationFormUsage,
  WorkflowFieldUsage,
  WorkflowFieldUsageReader,
} from './workflow-field-usage.port.js';

/**
 * Реализация порта использования атрибута в процессах (#631): ищет ключ
 * `cf.<uuid>` в документах маршрутов — в разделах окна перехода
 * (`form.sections[kind=fields].fields`), в валидаторах «Заполнены поля» и в
 * условиях решающих `decider_in` (источник «поле», Р8 #631), а также в
 * правилах общей выборки (#635): субъект `ref_field` (поле хоста) и
 * предикаты `field` в `query.where` у условий/проверок records. Оператор `?`
 * jsonb проверяет наличие элемента массива, сравнение идёт по точному ключу.
 * Маршруты — только опубликованные (черновик публикацией ещё не стал).
 * Формы создания считаются вместе с непубликуемыми черновиками: удаление
 * они не блокируют, но окно последствий обязано показать их (Review Focus
 * §9 #631) — `draft` различает черновик и опубликованную форму.
 *
 * Правила процесса (#448) — тоже место использования: событие
 * `field_changed {field}`, условия правила (предикаты `field` и субъект
 * `ref_field`), записи шагов (`writes[].field`) и условия шагов
 * (`steps[].condition` — субъект `ref_field` и предикаты `field`), включая
 * шаги «для каждой записи» (CTE шагов общий — вложенные видны там же).
 * Удаление атрибута перечисляет правило, а не только маршрут.
 */
@Injectable()
export class WorkflowFieldUsageProvider implements WorkflowFieldUsageReader {
  constructor(private readonly prisma: PrismaService) {}

  async workflowsUsingField(
    fieldId: string,
    opts: { typeId?: string } = {},
  ): Promise<WorkflowFieldUsage[]> {
    const key = customFieldKey(fieldId);
    return this.prisma.$queryRaw<WorkflowFieldUsage[]>(Prisma.sql`
      SELECT DISTINCT w.id, COALESCE(pt.name, w.name) AS name
      FROM workflows w
      LEFT JOIN workflow_scheme_entries se ON se.workflow_id = w.id
      LEFT JOIN process_types pt ON pt.id = se.process_type_id
      WHERE w.published_at IS NOT NULL
        AND w.owner_id IS NULL
        AND w.kind IN ('task', 'letter', 'project')
        ${opts.typeId ? Prisma.sql`AND se.process_type_id = ${opts.typeId}::uuid` : Prisma.empty}
        AND (
          EXISTS (
            SELECT 1
            FROM workflow_transitions t
            WHERE t.workflow_id = w.id
              AND t.archived_at IS NULL
              AND (
                EXISTS (
                  SELECT 1 FROM jsonb_array_elements(COALESCE(t.form->'sections', '[]'::jsonb)) s
                  WHERE t.form->>'enabled' = 'true'
                    AND s->>'kind' = 'fields'
                    AND s->'fields' ? ${key}
                )
                OR EXISTS (
                  SELECT 1 FROM jsonb_array_elements(COALESCE(t.rules->'validators', '[]'::jsonb)) v
                  WHERE v->>'kind' = 'fields_required'
                    AND v->'fields' ? ${key}
                )
                OR EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(COALESCE(t.rules->'conditions', '[]'::jsonb)) c
                  WHERE c->>'kind' = 'decider_in'
                    AND c->'source'->>'kind' = 'field'
                    AND c->'source'->>'field' = ${key}
                )
                OR EXISTS (
                  SELECT 1
                  FROM (
                    SELECT x AS elem
                    FROM jsonb_array_elements(COALESCE(t.rules->'conditions', '[]'::jsonb)) x
                    UNION ALL
                    SELECT v
                    FROM jsonb_array_elements(COALESCE(t.rules->'validators', '[]'::jsonb)) v
                  ) rules
                  WHERE rules.elem->>'kind' = 'records'
                    AND (
                      rules.elem->'query'->'subject'->>'field' = ${key}
                      OR EXISTS (
                        SELECT 1
                        FROM jsonb_array_elements(COALESCE(rules.elem->'query'->'where', '[]'::jsonb)) p
                        WHERE p->>'field' = ${key}
                      )
                    )
                )
              )
          )
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(w.rules, '[]'::jsonb)) r
            WHERE (
              r->'event'->>'kind' = 'field_changed'
              AND r->'event'->>'field' = ${key}
            )
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements(COALESCE(r->'conditions', '[]'::jsonb)) c
              WHERE c->>'kind' = 'records'
                AND (
                  c->'query'->'subject'->>'field' = ${key}
                  OR EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements(COALESCE(c->'query'->'where', '[]'::jsonb)) p
                    WHERE p->>'field' = ${key}
                  )
                )
            )
            OR EXISTS (
              SELECT 1
              FROM (
                SELECT s AS step
                FROM jsonb_array_elements(COALESCE(r->'steps', '[]'::jsonb)) s
                UNION ALL
                SELECT nested
                FROM jsonb_array_elements(COALESCE(r->'steps', '[]'::jsonb)) f
                CROSS JOIN LATERAL jsonb_array_elements(COALESCE(f->'steps', '[]'::jsonb)) nested
              ) steps
              WHERE EXISTS (
                SELECT 1
                FROM jsonb_array_elements(COALESCE(steps.step->'writes', '[]'::jsonb)) wr
                WHERE wr->>'field' = ${key}
              )
              OR (
                steps.step->'condition'->>'kind' = 'records'
                AND (
                  steps.step->'condition'->'query'->'subject'->>'field' = ${key}
                  OR EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements(
                      COALESCE(steps.step->'condition'->'query'->'where', '[]'::jsonb)
                    ) p
                    WHERE p->>'field' = ${key}
                  )
                )
              )
            )
          )
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(w.start_branches, '[]'::jsonb)) sb
            WHERE (
              sb->>'formMode' = 'custom'
              AND EXISTS (
                SELECT 1
                FROM jsonb_array_elements(COALESCE(sb->'form'->'fields', '[]'::jsonb)) f
                WHERE f->>'key' = ${key}
              )
            )
            OR EXISTS (
              SELECT 1
              FROM field_definitions fd
              WHERE fd.id = ${fieldId}::uuid
                AND jsonb_path_exists(
                  sb->'condition',
                  '$.** ? (@.number == $num || @.field == $num || @.matchAttr == $num || @.upperAttr == $num || @.returnAttr == $num)',
                  jsonb_build_object('num', fd.number)
                )
            )
          )
        )
      ORDER BY name
    `);
  }

  async creationFormsUsingField(fieldId: string): Promise<WorkflowCreationFormUsage[]> {
    const key = customFieldKey(fieldId);
    return this.prisma.$queryRaw<WorkflowCreationFormUsage[]>(Prisma.sql`
      SELECT DISTINCT w.kind, COALESCE(pt.name, w.name) AS name,
             (w.published_at IS NULL) AS draft
      FROM workflows w
      LEFT JOIN workflow_scheme_entries se ON se.workflow_id = w.id
      LEFT JOIN process_types pt ON pt.id = se.process_type_id
      WHERE w.kind IN ('task', 'letter', 'project')
        AND w.owner_id IS NULL
        AND (
          EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(w.creation->'fields', '[]'::jsonb)) f
            WHERE f->>'key' = ${key}
          )
          OR EXISTS (
            SELECT 1
            FROM jsonb_array_elements(COALESCE(w.start_branches, '[]'::jsonb)) sb
            CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sb->'form'->'fields', '[]'::jsonb)) f
            WHERE sb->>'formMode' = 'custom'
              AND f->>'key' = ${key}
          )
        )
      ORDER BY name
    `);
  }

  async formulaSlotsUsingField(fieldId: string): Promise<number> {
    const key = customFieldKey(fieldId);
    const rows = await this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT (
        (SELECT COUNT(*) FROM workflow_transitions t
          JOIN workflows w ON w.id = t.workflow_id
          WHERE t.archived_at IS NULL
            AND w.owner_id IS NULL
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(t.form->'sections', '[]'::jsonb)) s
              WHERE s->>'kind' = 'fields'
                AND s->'formulas' ? ${key}
            ))
        +
        (SELECT COUNT(*) FROM workflows w
          WHERE w.kind IN ('task', 'letter', 'project')
            AND w.owner_id IS NULL
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(COALESCE(w.creation->'fields', '[]'::jsonb)) f
              WHERE f->>'key' = ${key} AND f->'formula' IS NOT NULL
            ))
        +
        (SELECT COUNT(*) FROM workflows w
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(w.start_branches, '[]'::jsonb)) sb
          WHERE w.kind = 'task'
            AND w.owner_id IS NULL
            AND (
              (
                sb->>'formMode' = 'custom'
                AND EXISTS (
                  SELECT 1 FROM jsonb_array_elements(COALESCE(sb->'form'->'fields', '[]'::jsonb)) f
                  WHERE f->>'key' = ${key} AND f->'formula' IS NOT NULL
                )
              )
              OR EXISTS (
                SELECT 1
                FROM field_definitions fd
                WHERE fd.id = ${fieldId}::uuid
                  AND jsonb_path_exists(
                    sb->'condition',
                    '$.** ? (@.number == $num || @.field == $num || @.matchAttr == $num || @.upperAttr == $num || @.returnAttr == $num)',
                    jsonb_build_object('num', fd.number)
                  )
              )
            ))
      )::int AS count
    `);
    return rows[0]?.count ?? 0;
  }

  async numberIssuers(fieldId: string): Promise<NumberIssuer[]> {
    return this.prisma.$queryRaw<NumberIssuer[]>(Prisma.sql`
      SELECT DISTINCT se.process_type_id AS "processTypeId",
             t.id::text AS "transitionId",
             t.name AS "transitionName"
      FROM workflows w
      JOIN workflow_transitions t
        ON t.workflow_id = w.id AND t.archived_at IS NULL
      JOIN workflow_scheme_entries se ON se.workflow_id = w.id
      WHERE w.published_at IS NOT NULL
        AND w.owner_id IS NULL
        AND w.kind IN ('task', 'letter', 'project')
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(COALESCE(t.rules->'steps', '[]'::jsonb)) pf
          WHERE pf->>'kind' = 'assign_number'
            AND pf->>'fieldId' = ${fieldId}
        )
      ORDER BY t.name
    `);
  }
}
