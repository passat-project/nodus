import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  isValidBuiltinFilterId,
  systemBuiltinDefaultForViewKey,
  SystemRole,
  VIEWS_EVENTS,
  type ApplyCompanyFilterDefaultsBody,
  type AuthUser,
  type FilterWorkspaceResponse,
  type PinRef,
  type UpdateUserFilterPrefsBody,
  type ViewsWorkspaceQuery,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../core/ports/role-membership.port.js';
import { FilterDefaultsRepository } from './filter-defaults.repository.js';
import {
  isCompanyViewCompatibleWithViewKey,
  SavedViewsRepository,
} from './saved-views.repository.js';
import { SavedViewsService } from './saved-views.service.js';

/**
 * Сервис рабочего пространства фильтров, личных предпочтений и команды Администратора
 * «Применить для всех» (#1319).
 *
 * Права (отклонение O1, вердикт владельца 13.12.2026):
 * - Проверка `SystemRole.ADMIN` делается строго через `ROLE_MEMBERSHIP_READER.effectiveRoles(user.id)`
 *   (у `AuthUser` нет поля `roles`).
 * - Личные предпочтения (`user_filter_prefs`) используют `user.id` только из токена (защита от IDOR).
 */
@Injectable()
export class FilterDefaultsService {
  constructor(
    private readonly defaultsRepo: FilterDefaultsRepository,
    private readonly viewsRepo: SavedViewsRepository,
    private readonly viewsService: SavedViewsService,
    private readonly txRunner: TransactionRunner,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly roles: RoleMembershipReader,
    @Optional() private readonly events?: EventBus,
  ) {}

  /** Возвращает единое рабочее пространство фильтров поверхности (список + эффективная скрепка + поля). */
  async workspace(user: AuthUser, query: ViewsWorkspaceQuery): Promise<FilterWorkspaceResponse> {
    const [views, company, userPref, isAdmin] = await Promise.all([
      this.viewsService.listForWorkspace(user, query),
      this.defaultsRepo.findCompanyDefault(query.viewKey),
      this.defaultsRepo.findUserPref(user.id, query.viewKey),
      this.isSystemAdmin(user.id),
    ]);

    const companyDefaultsEpoch = company?.defaultsEpoch ?? 1;
    const companyFieldsEpoch = company?.fieldsEpoch ?? 1;

    const companyPin: PinRef | null = company?.defaultViewId
      ? { kind: 'view', viewId: company.defaultViewId }
      : company?.defaultBuiltinId
        ? { kind: 'builtin', builtinId: company.defaultBuiltinId }
        : null;

    const systemBuiltin = systemBuiltinDefaultForViewKey(query.viewKey);
    // Если админ уже применил корпоративный дефолт (`defaultsEpoch > 1`), включая явный сброс в `null`,
    // не откатываемся обратно к системному `recent_14d`.
    const fallbackPin: PinRef | null =
      companyDefaultsEpoch > 1
        ? companyPin
        : (companyPin ?? (systemBuiltin ? { kind: 'builtin', builtinId: systemBuiltin } : null));

    let effectivePin: PinRef | null;
    if (!userPref || userPref.pinnedEpoch < companyDefaultsEpoch) {
      effectivePin = fallbackPin;
    } else if (userPref.pinnedViewId) {
      effectivePin = { kind: 'view', viewId: userPref.pinnedViewId };
    } else if (userPref.pinnedBuiltinId) {
      effectivePin = { kind: 'builtin', builtinId: userPref.pinnedBuiltinId };
    } else {
      // Пользователь явно открепил фильтр в текущей эпохе.
      effectivePin = null;
    }

    // Страховка: если закреплённый viewId не виден текущему пользователю, не возвращаем битую ссылку.
    if (effectivePin?.kind === 'view') {
      const targetId = effectivePin.viewId;
      if (!views.some((v) => v.id === targetId)) {
        effectivePin = null;
      }
    }

    const companyVisibleFields = Array.isArray(company?.visibleFieldsJson)
      ? (company.visibleFieldsJson as string[])
      : null;
    const userVisibleFields = Array.isArray(userPref?.visibleFieldsJson)
      ? (userPref.visibleFieldsJson as string[])
      : null;

    const effectiveVisibleFields =
      !userPref || userPref.fieldsEpoch < companyFieldsEpoch
        ? companyVisibleFields
        : userVisibleFields;

    return {
      viewKey: query.viewKey,
      entity: query.entity,
      views,
      effectivePin,
      effectiveVisibleFields,
      companyDefaultsMeta: {
        defaultsEpoch: companyDefaultsEpoch,
        fieldsEpoch: companyFieldsEpoch,
        defaultPin: companyPin,
        visibleFields: companyVisibleFields,
        updatedAt: company?.updatedAt ? company.updatedAt.toISOString() : null,
      },
      canManageCompanyDefaults: isAdmin,
    };
  }

  /** Обновляет личные настройки (скрепку и/или видимые поля) и возвращает свежий `workspace`. */
  async upsertUserPref(
    user: AuthUser,
    viewKey: string,
    body: UpdateUserFilterPrefsBody,
  ): Promise<FilterWorkspaceResponse> {
    let prePinnedView: Awaited<ReturnType<SavedViewsRepository['findById']>> = null;
    if (body.pinned !== undefined && body.pinned !== null) {
      if (body.pinned.kind === 'view') {
        // Все БД-чтения прав выполняем ДО транзакции (без обращения к пулу мимо `tx`).
        if (typeof this.viewsRepo.findById === 'function') {
          prePinnedView = await this.viewsRepo.findById(body.pinned.viewId);
        }
        const canSee =
          prePinnedView && typeof this.viewsService.canViewRow === 'function'
            ? await this.viewsService.canViewRow(user, prePinnedView)
            : await this.viewsService.canViewById(user, body.pinned.viewId);
        if (!canSee) throw DomainException.notFound('Saved view not found');
      } else if (!isValidBuiltinFilterId(body.entity, body.pinned.builtinId)) {
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Unknown builtin filter id',
          { entity: body.entity, builtinId: body.pinned.builtinId },
          422,
        );
      }
    }

    try {
      await this.txRunner.run(async (tx) => {
        if (body.pinned?.kind === 'view' && typeof this.viewsRepo.lockById === 'function') {
          const locked = await this.viewsRepo.lockById(body.pinned.viewId, tx, 'share');
          if (!locked) throw DomainException.notFound('Saved view not found');
          // Синхронно перепроверяем видимость `locked` внутри tx (TOCTOU смены company ↔ personal без БД-чтений мимо tx).
          const stillVisible =
            locked.scopeKind === 'journal'
              ? locked.level === 'company' ||
                (locked.level === 'personal' && locked.ownerId === user.id)
              : prePinnedView !== null &&
                locked.level === prePinnedView.level &&
                locked.ownerId === prePinnedView.ownerId &&
                locked.scopeKind === prePinnedView.scopeKind &&
                locked.projectId === prePinnedView.projectId &&
                locked.registryId === prePinnedView.registryId &&
                locked.typeId === prePinnedView.typeId;
          if (!stillVisible) {
            throw DomainException.notFound('Saved view not found');
          }
        }
        const company = await this.defaultsRepo.findCompanyDefault(viewKey, tx);
        const companyDefaultsEpoch = company?.defaultsEpoch ?? 1;
        const companyFieldsEpoch = company?.fieldsEpoch ?? 1;

        await this.defaultsRepo.upsertUserPref(
          {
            userId: user.id,
            viewKey,
            hasPinned: body.pinned !== undefined,
            pinned: body.pinned ?? null,
            pinnedEpoch: companyDefaultsEpoch,
            hasVisibleFields: body.visibleFields !== undefined,
            visibleFields: body.visibleFields ?? null,
            fieldsEpoch: companyFieldsEpoch,
          },
          tx,
        );
      });
    } catch (err) {
      if (isForeignKeyError(err)) throw DomainException.notFound('Saved view not found');
      throw err;
    }

    return this.workspace(user, {
      viewKey,
      entity: body.entity,
      ...(body.projectId ? { projectId: body.projectId } : {}),
      ...(body.registryId ? { registryId: body.registryId } : {}),
    });
  }

  /** Команда Администратора «Применить для всех»: инкремент эпох + WS-уведомление всем онлайн. */
  async applyForAll(
    user: AuthUser,
    body: ApplyCompanyFilterDefaultsBody,
  ): Promise<FilterWorkspaceResponse> {
    // На привилегированной мутации обходим 30-секундный кэш ролей (`fresh: true`, W17-28).
    if (!(await this.isSystemAdmin(user.id, true))) {
      throw DomainException.forbidden('Only system administrator can apply defaults for all');
    }

    if (body.applyDefaultFilter && !body.defaultViewId && body.defaultBuiltinId) {
      if (!isValidBuiltinFilterId(body.entity, body.defaultBuiltinId)) {
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Unknown builtin filter id',
          { entity: body.entity, builtinId: body.defaultBuiltinId },
          422,
        );
      }
    }

    try {
      await this.txRunner.run(async (tx) => {
        if (body.applyDefaultFilter && body.defaultViewId) {
          const view =
            typeof this.viewsRepo.lockById === 'function'
              ? await this.viewsRepo.lockById(body.defaultViewId, tx, 'share')
              : await this.viewsRepo.findById(body.defaultViewId, tx);
          if (
            !view ||
            view.level !== 'company' ||
            view.scopeKind !== 'journal' ||
            view.entity !== body.entity ||
            !isCompanyViewCompatibleWithViewKey(body.entity, view.viewKey, body.viewKey)
          ) {
            throw new DomainException(
              ErrorCode.LIST_FIELD_INVALID,
              'Default view for all must be a company-level filter compatible with the surface',
              { viewId: body.defaultViewId, entity: body.entity, viewKey: body.viewKey },
              422,
            );
          }
        }
        await this.defaultsRepo.applyCompanyDefaults(
          {
            viewKey: body.viewKey,
            applyDefaultFilter: body.applyDefaultFilter,
            defaultViewId: body.defaultViewId ?? null,
            defaultBuiltinId: body.defaultBuiltinId ?? null,
            applyVisibleFields: body.applyVisibleFields,
            visibleFields: body.visibleFields ?? null,
            updatedBy: user.id,
          },
          tx,
        );
        if (this.events) {
          await this.events.emit(
            tx,
            VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
            { viewKey: body.viewKey, entity: body.entity, kind: 'defaults' },
            { actorId: user.id },
          );
        }
      });
    } catch (err) {
      if (isForeignKeyError(err)) {
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Default view for all must be a company-level filter of the same entity',
          { viewId: body.defaultViewId, entity: body.entity },
          422,
        );
      }
      throw err;
    }

    return this.workspace(user, {
      viewKey: body.viewKey,
      entity: body.entity,
      ...(body.projectId ? { projectId: body.projectId } : {}),
      ...(body.registryId ? { registryId: body.registryId } : {}),
    });
  }

  private async isSystemAdmin(userId: string, fresh = false): Promise<boolean> {
    const roleList = await this.roles.effectiveRoles(
      userId,
      undefined,
      fresh ? { fresh: true } : undefined,
    );
    return roleList.some((r) => r.code === SystemRole.ADMIN);
  }
}

/** Распознаёт ошибку нарушения FK Prisma (`P2003`) при параллельном удалении `saved_views`. */
function isForeignKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2003'
  );
}
