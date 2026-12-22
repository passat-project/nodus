import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type {
  ProjectFieldScope,
  ProjectFieldUsageReader,
  ProjectFormUsage,
} from './project-field-usage.port.js';

/**
 * Реализация порта использования атрибутов в проектах (#556, Р11).
 * `?` jsonb проверяет наличие ключа; GIN `jsonb_path_ops` его не
 * поддерживает — операции редкие и администраторские (окно удаления),
 * поэтому полный скан допустим (PostgreSQL GIN jsonb_path_ops).
 */
@Injectable()
export class ProjectFieldUsageProvider implements ProjectFieldUsageReader {
  constructor(private readonly prisma: PrismaService) {}

  async countValues(scope: ProjectFieldScope, fieldId: string): Promise<number> {
    const table = scope === 'project' ? 'projects' : 'project_nodes';
    const rows = await this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*)::bigint AS count FROM ${Prisma.raw(`"${table}"`)}
      WHERE custom_fields ? ${fieldId}
    `);
    return Number(rows[0]?.count ?? 0);
  }

  /** Число проектов/папок с > 1 значением в массиве атрибута (#1748). */
  async countMultiValues(scope: ProjectFieldScope, fieldId: string): Promise<number> {
    const table = scope === 'project' ? 'projects' : 'project_nodes';
    const rows = await this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*)::bigint AS count FROM ${Prisma.raw(`"${table}"`)}
      WHERE jsonb_typeof(custom_fields -> ${fieldId}) = 'array'
        AND jsonb_array_length(custom_fields -> ${fieldId}) > 1
    `);
    return Number(rows[0]?.count ?? 0);
  }

  async formsUsingField(fieldId: string): Promise<ProjectFormUsage[]> {
    const cfKey = `cf.${fieldId}`;
    return this.prisma.$queryRaw<ProjectFormUsage[]>(Prisma.sql`
      SELECT DISTINCT 'project_type'::text AS kind, "name", false AS draft
      FROM "project_types"
      WHERE "form"->'fields' @> jsonb_build_array(jsonb_build_object('fieldId', ${fieldId}::text))
        OR position(${fieldId}::text in coalesce("roles_json"::text, '')) > 0
        OR position(${fieldId}::text in coalesce("folder_tree_json"::text, '')) > 0
        OR position(${fieldId}::text in coalesce("scheme_json"::text, '')) > 0
      UNION ALL
      SELECT DISTINCT 'node_kind'::text AS kind, "name", false AS draft
      FROM "node_kinds"
      WHERE "config"->'form'->'fields'
            @> jsonb_build_array(jsonb_build_object('fieldId', ${fieldId}::text))
        OR position(${fieldId}::text in coalesce(("config"->'indicators')::text, '')) > 0
        OR position(${cfKey}::text in coalesce(("config"->'actions')::text, '')) > 0
      ORDER BY name
    `);
  }
}
