import { ErrorCode, Permission, type FormulaNode, type RecordUserRole } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type {
  EmployeeFormulaRecord,
  EmployeeFormulaValues,
} from '../../directory/ports/employee-formula-values.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import { neededSources, type NeededSources } from './formula-context.helpers.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Проверка формата UUID для безопасной передачи в `loadProfiles`. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Проверяет, что сохраняемая формула ячейки не читает защищённые поля профилей
 * сотрудников (`email`, `roles`, `mobilePhone`, `birthDate`, `workRate`, кастомные
 * поля `employeeCard` и т.д.) через `record_user` или `ref_field(user)` при
 * отсутствии у актора `Permission.DIRECTORY_READ` (#1918).
 * Предотвращает обход ограничения `W2-04-7` через `PUT /<host>/:id/formulas/:fieldId`.
 */
export function assertFormulaEmployeesAccessible(
  ast: FormulaNode,
  snapshot: FormulaRegistrySnapshot,
  actor?: ProjectActor,
): void {
  if (!actor || actor.permissions.includes(Permission.DIRECTORY_READ)) return;
  const isUserRef = (fieldNumber: number): boolean =>
    snapshot.byNumber.get(fieldNumber)?.type === 'user';

  const deny = (): never => {
    throw new DomainException(
      ErrorCode.FORMULA_SOURCE_FORBIDDEN,
      'Formula references protected employee fields without directory.read permission',
      {
        issues: [
          {
            code: 'source_forbidden',
            path: '',
            message: 'directory.read permission required for employee fields',
          },
        ],
      },
      422,
    );
  };

  const visit = (node: FormulaNode): void => {
    switch (node.kind) {
      case 'system':
        if (node.source.kind === 'record_user' && node.key !== 'displayName') deny();
        if (
          node.source.kind === 'ref_field' &&
          (node.entity === 'employee' || isUserRef(node.source.field)) &&
          node.key !== 'displayName'
        ) {
          deny();
        }
        return;
      case 'field':
        if (node.source.kind === 'record_user') deny();
        if (node.source.kind === 'ref_field' && isUserRef(node.source.field)) deny();
        return;
      case 'op':
      case 'call':
        for (const arg of node.args) visit(arg);
        return;
      case 'aggregate':
        if (node.filter) visit(node.filter);
        return;
      case 'registry_lookup':
        visit(node.lookup);
        return;
      case 'literal':
        return;
    }
  };
  visit(ast);
}

/**
 * Урезает профиль чужого сотрудника до публично видимого минимума (`displayName`)
 * при интерактивном вычислении формулы без права `Permission.DIRECTORY_READ` (#1918):
 * защищает `email`, `roles`, `mobilePhone`, `birthDate`, `workRate`, оргструктуру и
 * кастомные атрибуты карточки сотрудника от чтения в обход RBAC справочника.
 */
function redactEmployeeProfile(profile: EmployeeFormulaRecord): EmployeeFormulaRecord {
  return {
    id: profile.id,
    values: {},
    system: {
      displayName: profile.system.displayName,
    },
  };
}

/** Результат батч-загрузки профилей сотрудников для контекста формулы (#1808 Р4). */
export interface LoadedEmployeeSources {
  currentUser: EmployeeFormulaRecord | null;
  recordUsers: Map<RecordUserRole, EmployeeFormulaRecord | null>;
  refEmployeeCache: Map<number, EmployeeFormulaRecord | null>;
  /** Все загруженные непустые профили — для общей батч-загрузки `enum`-справочников. */
  all: EmployeeFormulaRecord[];
}

/**
 * Предзагружает все профили сотрудников, упомянутые в зависимостях формул
 * (`current_user`, `record_user`, одиночные `ref_field(user)`), ровно одним
 * пакетным вызовом `EMPLOYEE_FORMULA_VALUES.loadProfiles` (с кэшем операции).
 */
export async function preloadEmployeeSources(args: {
  employeeValues?: EmployeeFormulaValues;
  host: FormulaRecordData;
  actingUserId?: string;
  /** Интерактивный актор (`undefined` для системного/фонового пересчёта): без `directory.read` чужие профили урезаются. */
  visibilityActor?: ProjectActor;
  needed: NeededSources;
  deps: readonly FormulaDependency[];
  snapshot: FormulaRegistrySnapshot;
  employeeCache: Map<string, EmployeeFormulaRecord | null>;
  tx?: TransactionClient;
}): Promise<LoadedEmployeeSources> {
  const {
    employeeValues,
    host,
    actingUserId,
    visibilityActor,
    needed,
    deps,
    snapshot,
    employeeCache,
    tx,
  } = args;
  const canReadDirectory =
    !visibilityActor || visibilityActor.permissions.includes(Permission.DIRECTORY_READ);
  const recordUserIds = new Map<RecordUserRole, string>();
  const refEmployeeIds = new Map<number, string>();
  const userIds = new Set<string>();

  if (needed.currentUser && actingUserId && UUID_RE.test(actingUserId)) {
    userIds.add(actingUserId);
  }
  for (const role of needed.recordUserRoles) {
    // Сначала берём `systemRefs` (сохранённые UUID до подмены на ФИО в `FormulaTitleService`),
    // затем обычное `host.system[role]`.
    const raw = host.systemRefs?.[role] ?? host.system[role];
    if (typeof raw === 'string' && UUID_RE.test(raw)) {
      recordUserIds.set(role, raw);
      userIds.add(raw);
    }
  }
  if (needed.refs) {
    for (const dep of deps) {
      if ((dep.kind !== 'ref' && dep.kind !== 'system') || dep.refField === undefined) continue;
      if (refEmployeeIds.has(dep.refField)) continue;
      const def = snapshot.byNumber.get(dep.refField);
      if (!def || def.type !== 'user') continue;
      const settings = (def.settings ?? {}) as { multiple?: unknown };
      if (settings.multiple === true) continue;
      const raw = host.values[def.id];
      if (typeof raw === 'string' && UUID_RE.test(raw)) {
        refEmployeeIds.set(dep.refField, raw);
        userIds.add(raw);
      } else {
        // Помечаем слот как ссылочный на сотрудника (с пустым значением), чтобы не ходить в `resolveRefSource`.
        refEmployeeIds.set(dep.refField, '');
      }
    }
  }

  if (employeeValues && userIds.size > 0) {
    const missing = [...userIds].filter((id) => !employeeCache.has(id));
    if (missing.length > 0) {
      const loaded = await employeeValues.loadProfiles(missing, tx);
      for (const id of missing) {
        employeeCache.set(id, loaded.get(id) ?? null);
      }
    }
  }

  const getProfile = (id: string | undefined): EmployeeFormulaRecord | null => {
    if (!id) return null;
    const raw = employeeCache.get(id) ?? null;
    if (!raw) return null;
    if (canReadDirectory || id === visibilityActor?.id) return raw;
    return redactEmployeeProfile(raw);
  };

  const currentUser = needed.currentUser ? getProfile(actingUserId) : null;
  const recordUsers = new Map<RecordUserRole, EmployeeFormulaRecord | null>();
  for (const [role, uid] of recordUserIds) {
    recordUsers.set(role, getProfile(uid));
  }
  const refEmployeeCache = new Map<number, EmployeeFormulaRecord | null>();
  for (const [fieldNumber, uid] of refEmployeeIds) {
    refEmployeeCache.set(fieldNumber, uid ? getProfile(uid) : null);
  }

  const uniqueProfiles = new Map<string, EmployeeFormulaRecord>();
  for (const profile of [currentUser, ...recordUsers.values(), ...refEmployeeCache.values()]) {
    if (profile) uniqueProfiles.set(profile.id, profile);
  }

  return {
    currentUser,
    recordUsers,
    refEmployeeCache,
    all: [...uniqueProfiles.values()],
  };
}

/**
 * Пакетный прогрев кэша профилей сотрудников для страницы списка записей
 * (`applyTypeFormulas`, #1808): собирает всех упомянутых в формулах привязки
 * пользователей (`current_user`, `record_user`, одиночные `ref_field(user)`)
 * по всем хостам страницы и грузит их одним вызовом `loadProfiles` без N+1.
 */
export async function prefetchEmployeeSourcesBatch(args: {
  employeeValues?: EmployeeFormulaValues;
  hosts: readonly FormulaRecordData[];
  snapshot: FormulaRegistrySnapshot;
  ownByHost: ReadonlyMap<string, readonly string[]>;
  extractDeps: (ast: unknown) => readonly FormulaDependency[];
  actingUserId?: string;
  employeeCache: Map<string, EmployeeFormulaRecord | null>;
  tx?: TransactionClient;
}): Promise<void> {
  const {
    employeeValues,
    hosts,
    snapshot,
    ownByHost,
    extractDeps,
    actingUserId,
    employeeCache,
    tx,
  } = args;
  if (!employeeValues || hosts.length === 0) return;

  const userIds = new Set<string>();
  const depsByPlace = new Map<string, readonly FormulaDependency[]>();

  for (const host of hosts) {
    if (!host.placeId) continue;
    const slots = snapshot.bindingFormulas.get(host.placeId) ?? [];
    if (slots.length === 0) continue;
    const own = new Set(ownByHost.get(host.id) ?? []);
    const pending = slots.filter((slot) => !own.has(slot.definitionId));
    if (pending.length === 0) continue;

    // Кэшируем `extractDeps` на уровне `placeId` (или считаем по pending, если есть own-перекрытия).
    let deps: readonly FormulaDependency[];
    if (own.size === 0 && depsByPlace.has(host.placeId)) {
      deps = depsByPlace.get(host.placeId)!;
    } else {
      deps = pending.flatMap((slot) => extractDeps(slot.ast));
      if (own.size === 0) depsByPlace.set(host.placeId, deps);
    }

    const needed = neededSources(deps);
    if (needed.currentUser && actingUserId && UUID_RE.test(actingUserId)) {
      userIds.add(actingUserId);
    }
    for (const role of needed.recordUserRoles) {
      const raw = host.systemRefs?.[role] ?? host.system[role];
      if (typeof raw === 'string' && UUID_RE.test(raw)) userIds.add(raw);
    }
    if (needed.refs) {
      for (const dep of deps) {
        if ((dep.kind !== 'ref' && dep.kind !== 'system') || dep.refField === undefined) continue;
        const def = snapshot.byNumber.get(dep.refField);
        if (!def || def.type !== 'user') continue;
        if (((def.settings ?? {}) as { multiple?: unknown }).multiple === true) continue;
        const raw = host.values[def.id];
        if (typeof raw === 'string' && UUID_RE.test(raw)) userIds.add(raw);
      }
    }
  }

  const missing = [...userIds].filter((id) => !employeeCache.has(id));
  if (missing.length === 0) return;
  const loaded = await employeeValues.loadProfiles(missing, tx);
  for (const id of missing) {
    employeeCache.set(id, loaded.get(id) ?? null);
  }
}
