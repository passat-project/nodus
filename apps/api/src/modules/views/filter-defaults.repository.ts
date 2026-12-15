import { Injectable } from '@nestjs/common';
import type { PinRef } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

export type CompanyFilterDefaultRow = Prisma.CompanyFilterDefaultGetPayload<Record<string, never>>;
export type UserFilterPrefRow = Prisma.UserFilterPrefGetPayload<Record<string, never>>;

/**
 * Хранилище корпоративных дефолтов (`company_filter_defaults`) и личных настроек
 * панелей фильтров (`user_filter_prefs`, #1319).
 *
 * Все записи с эпохами атомарны (`INSERT ... ON CONFLICT DO UPDATE`), а очистка ссылок
 * при удалении/переводе `SavedView` идёт в той же транзакции под `FOR UPDATE`.
 */
@Injectable()
export class FilterDefaultsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findCompanyDefault(
    viewKey: string,
    tx?: TransactionClient,
  ): Promise<CompanyFilterDefaultRow | null> {
    return (tx ?? this.prisma).companyFilterDefault.findUnique({ where: { viewKey } });
  }

  findUserPref(
    userId: string,
    viewKey: string,
    tx?: TransactionClient,
  ): Promise<UserFilterPrefRow | null> {
    return (tx ?? this.prisma).userFilterPref.findUnique({
      where: { userId_viewKey: { userId, viewKey } },
    });
  }

  /**
   * Атомарная раскатка корпоративных настроек «Применить для всех»:
   * при первой вставке (до неё строки не было) ставим эпоху `2` по каждой включённой
   * оси, чтобы гарантированно перебить пользователей, успевших закрепить свой фильтр
   * с `pinned_epoch = 1` до первого админского дефолта.
   */
  async applyCompanyDefaults(
    params: {
      viewKey: string;
      applyDefaultFilter: boolean;
      defaultViewId: string | null;
      defaultBuiltinId: string | null;
      applyVisibleFields: boolean;
      visibleFields: readonly string[] | null;
      updatedBy: string;
    },
    tx?: TransactionClient,
  ): Promise<CompanyFilterDefaultRow> {
    const db = tx ?? this.prisma;
    const initDefEpoch = params.applyDefaultFilter ? 2 : 1;
    const initFieldsEpoch = params.applyVisibleFields ? 2 : 1;
    const fieldsJson =
      params.applyVisibleFields && params.visibleFields !== null
        ? JSON.stringify(params.visibleFields)
        : null;

    const rows = await db.$queryRaw<
      {
        viewKey: string;
        defaultViewId: string | null;
        defaultBuiltinId: string | null;
        visibleFieldsJson: Prisma.JsonValue | null;
        defaultsEpoch: number;
        fieldsEpoch: number;
        updatedBy: string;
        updatedAt: Date;
      }[]
    >(Prisma.sql`
      INSERT INTO "company_filter_defaults" (
        "view_key",
        "default_view_id",
        "default_builtin_id",
        "visible_fields_json",
        "defaults_epoch",
        "fields_epoch",
        "updated_by",
        "updated_at"
      ) VALUES (
        ${params.viewKey},
        ${params.applyDefaultFilter ? params.defaultViewId : null}::uuid,
        ${params.applyDefaultFilter ? params.defaultBuiltinId : null}::text,
        ${fieldsJson}::jsonb,
        ${initDefEpoch}::int,
        ${initFieldsEpoch}::int,
        ${params.updatedBy}::uuid,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("view_key") DO UPDATE SET
        "default_view_id" = CASE
          WHEN ${params.applyDefaultFilter}::boolean THEN ${params.defaultViewId}::uuid
          ELSE "company_filter_defaults"."default_view_id"
        END,
        "default_builtin_id" = CASE
          WHEN ${params.applyDefaultFilter}::boolean THEN ${params.defaultBuiltinId}::text
          ELSE "company_filter_defaults"."default_builtin_id"
        END,
        "defaults_epoch" = CASE
          WHEN ${params.applyDefaultFilter}::boolean THEN "company_filter_defaults"."defaults_epoch" + 1
          ELSE "company_filter_defaults"."defaults_epoch"
        END,
        "visible_fields_json" = CASE
          WHEN ${params.applyVisibleFields}::boolean THEN ${fieldsJson}::jsonb
          ELSE "company_filter_defaults"."visible_fields_json"
        END,
        "fields_epoch" = CASE
          WHEN ${params.applyVisibleFields}::boolean THEN "company_filter_defaults"."fields_epoch" + 1
          ELSE "company_filter_defaults"."fields_epoch"
        END,
        "updated_by" = ${params.updatedBy}::uuid,
        "updated_at" = CURRENT_TIMESTAMP
      RETURNING
        "view_key" AS "viewKey",
        "default_view_id"::text AS "defaultViewId",
        "default_builtin_id" AS "defaultBuiltinId",
        "visible_fields_json" AS "visibleFieldsJson",
        "defaults_epoch" AS "defaultsEpoch",
        "fields_epoch" AS "fieldsEpoch",
        "updated_by"::text AS "updatedBy",
        "updated_at" AS "updatedAt"
    `);
    return rows[0]!;
  }

  /** Выборочный UPSERT личных предпочтений: обновляет только присланные оси (pinned / visibleFields). */
  async upsertUserPref(
    params: {
      userId: string;
      viewKey: string;
      hasPinned: boolean;
      pinned: PinRef | null;
      pinnedEpoch: number;
      hasVisibleFields: boolean;
      visibleFields: readonly string[] | null;
      fieldsEpoch: number;
    },
    tx?: TransactionClient,
  ): Promise<UserFilterPrefRow> {
    const db = tx ?? this.prisma;
    const pinnedViewId = params.pinned?.kind === 'view' ? params.pinned.viewId : null;
    const pinnedBuiltinId = params.pinned?.kind === 'builtin' ? params.pinned.builtinId : null;
    const fieldsJson =
      params.hasVisibleFields && params.visibleFields !== null
        ? (params.visibleFields as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull;

    const updateData: Prisma.UserFilterPrefUncheckedUpdateInput = {};
    if (params.hasPinned) {
      updateData.pinnedViewId = pinnedViewId;
      updateData.pinnedBuiltinId = pinnedBuiltinId;
      updateData.pinnedEpoch = params.pinnedEpoch;
    }
    if (params.hasVisibleFields) {
      updateData.visibleFieldsJson = fieldsJson;
      updateData.fieldsEpoch = params.fieldsEpoch;
    }

    return db.userFilterPref.upsert({
      where: { userId_viewKey: { userId: params.userId, viewKey: params.viewKey } },
      create: {
        userId: params.userId,
        viewKey: params.viewKey,
        pinnedViewId: params.hasPinned ? pinnedViewId : null,
        pinnedBuiltinId: params.hasPinned ? pinnedBuiltinId : null,
        pinnedEpoch: params.hasPinned ? params.pinnedEpoch : 0,
        visibleFieldsJson: params.hasVisibleFields ? fieldsJson : Prisma.JsonNull,
        fieldsEpoch: params.hasVisibleFields ? params.fieldsEpoch : 0,
      },
      update: updateData,
    });
  }

  /**
   * Транзакционно чистит висячие ссылки на удаляемый (или переведённый в личный) `SavedView`.
   * Порядок блокировок (§6.5): `saved_views` → `company_filter_defaults` → `user_filter_prefs`.
   */
  async clearViewReferences(
    tx: TransactionClient,
    viewId: string,
    keepOwnerId?: string,
  ): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      SELECT "view_key" FROM "company_filter_defaults"
      WHERE "default_view_id" = ${viewId}::uuid
      FOR UPDATE
    `);
    await tx.companyFilterDefault.updateMany({
      where: { defaultViewId: viewId },
      data: { defaultViewId: null },
    });
    await tx.userFilterPref.updateMany({
      where: keepOwnerId
        ? { pinnedViewId: viewId, userId: { not: keepOwnerId } }
        : { pinnedViewId: viewId },
      data: { pinnedViewId: null },
    });
  }
}
