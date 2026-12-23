import type { RecordUserRole } from '@nodus/contracts';
import type { FormulaDependency } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  EmployeeFormulaRecord,
  EmployeeFormulaValues,
} from '../../directory/ports/employee-formula-values.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import type { NeededSources } from './formula-context.helpers.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Проверка формата UUID для безопасной передачи в `loadProfiles`. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  needed: NeededSources;
  deps: readonly FormulaDependency[];
  snapshot: FormulaRegistrySnapshot;
  employeeCache: Map<string, EmployeeFormulaRecord | null>;
  tx?: TransactionClient;
}): Promise<LoadedEmployeeSources> {
  const { employeeValues, host, actingUserId, needed, deps, snapshot, employeeCache, tx } = args;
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

  const getProfile = (id: string | undefined): EmployeeFormulaRecord | null =>
    id ? (employeeCache.get(id) ?? null) : null;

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
