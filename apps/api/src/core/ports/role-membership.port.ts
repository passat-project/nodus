import type { InjectionToken } from '@nestjs/common';
import type { Permission } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Порт расчёта ролей и прав сотрудника (ADR-0012, ADR-0034 п. 4) — с #379
 * ЕДИНСТВЕННЫЙ источник прав для входа, refresh и `/auth/me`. Состав:
 * прямые роли (`user_roles`) ∪ роли, привязанные к управленческому
 * подразделению сотрудника и всем его предкам (`department_roles`).
 * Юридическая структура не участвует, привязка архивного подразделения прав
 * не даёт. Потребители: auth (`identity.loader.ts`), далее #432 и #382.
 */
/** Параметры расчёта ролей и прав с учётом «Режима администратора» (#2018). */
export interface RoleMembershipOptions {
  /** Обойти 30-секундный in-process кэш (обязательно при выпуске JWT и привилегированных мутациях). */
  fresh?: boolean;
  /** Включить неактивных/приглашённых сотрудников (bind-проверка при приглашении, #1639). */
  includeInactive?: boolean;
  /** Игнорировать `RequestSecurityContext` текущего HTTP-запроса (для `IdentityLoader` и bind-проверки целевых ролей). */
  bypassSecurityContext?: boolean;
  /** Явно исключить роль `admin` (с фолбэком на `employee`, если других ролей нет). */
  excludeAdmin?: boolean;
}

export interface RoleMembershipReader {
  /** Прямые роли ∪ роли подразделения и его предков. */
  effectiveRoleIds(
    userId: string,
    tx?: TransactionClient,
    opts?: RoleMembershipOptions,
  ): Promise<string[]>;

  /** Те же роли с кодом справочника (`admin`, `employee`, …) — доступ к типу
   *  процесса сравнивается по id, а «администратор» узнаётся по коду (#432). */
  effectiveRoles(
    userId: string,
    tx?: TransactionClient,
    opts?: RoleMembershipOptions,
  ): Promise<{ id: string; code: string }[]>;

  /** Объединение прав этих ролей — только значения каталога `Permission`, по алфавиту. */
  effectivePermissions(
    userId: string,
    tx?: TransactionClient,
    opts?: RoleMembershipOptions,
  ): Promise<Permission[]>;

  /** Активные сотрудники — держатели права (#55): адресаты «сверху» в
   *  регистрации письма — держатели `correspondence.resolve`. Учитывает
   *  прямые роли и роли управленческих подразделений (та же семантика, что
   *  `effectivePermissions`, но одним запросом на всех). По ФИО.
   *  `opts.fresh = true` обходит 30-секундный кэш (обязательно в обработчиках отзыва прав). */
  holdersOf(
    permission: Permission,
    tx?: TransactionClient,
    opts?: { fresh?: boolean },
  ): Promise<PermissionHolder[]>;

  /** Ссылки на роли по списку ID (#1208): для валидации и подписей правил доступа БЗ. */
  roleRefs?(
    ids: readonly string[],
    tx?: TransactionClient,
  ): Promise<{ id: string; code: string; name: string }[]>;

  /** Активные сотрудники — носители любой из указанных ролей (прямо или через дерево подразделений, #1466). */
  memberIdsOfRoles?(roleIds: readonly string[], tx?: TransactionClient): Promise<string[]>;
}

/** Держатель права: минимальные данные для выбора сотрудника в поле. */
export interface PermissionHolder {
  id: string;
  displayName: string;
}

export const ROLE_MEMBERSHIP_READER: InjectionToken = 'ROLE_MEMBERSHIP_READER';
