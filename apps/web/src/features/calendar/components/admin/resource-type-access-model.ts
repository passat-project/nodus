import { ui, type ResourceAccessRule, type ResourceTypeAccess } from '@nodus/contracts';

/** Вид субъекта в списке особых прав типа ресурса (1:1 с `RegistryAccessEditor`). */
export type ResourceSubjectKind = 'role' | 'department' | 'user';

/** Ключи операций доступа типа ресурса. */
export const RESOURCE_ACCESS_ACTIONS = ['book', 'manageResources'] as const;
export type ResourceAccessAction = (typeof RESOURCE_ACCESS_ACTIONS)[number];

/** Набор флагов доступа к типу ресурса. */
export interface ResourceAccessFlags {
  book: boolean;
  manageResources: boolean;
}

/** Быстрые пресеты уровня доступа для поповера. */
export type ResourceAccessPresetId = 'none' | 'book' | 'manage' | 'full';

/** Строка списка особых прав (роль, подразделение или сотрудник). */
export interface ResourceAccessSubjectEntry {
  kind: ResourceSubjectKind;
  id: string;
  effectiveFlags: ResourceAccessFlags;
}

/** Переводит пресет в пару булевых флагов доступа. */
export function presetToResourceFlags(preset: ResourceAccessPresetId): ResourceAccessFlags {
  switch (preset) {
    case 'none':
      return { book: false, manageResources: false };
    case 'book':
      return { book: true, manageResources: false };
    case 'manage':
      return { book: false, manageResources: true };
    case 'full':
      return { book: true, manageResources: true };
  }
}

/** Определяет активный пресет по паре флагов. */
export function detectResourceAccessPreset(flags: ResourceAccessFlags): ResourceAccessPresetId {
  if (flags.book && flags.manageResources) return 'full';
  if (flags.manageResources) return 'manage';
  if (flags.book) return 'book';
  return 'none';
}

/** Возвращает человекочитаемое название уровня доступа. */
export function describeResourceLevel(flags: ResourceAccessFlags): string {
  const presets = ui.calendar.admin.access.presets;
  return presets[detectResourceAccessPreset(flags)];
}

/** Возвращает краткое пояснение для строки «Все сотрудники». */
export function describeResourceEveryoneHint(flags: ResourceAccessFlags): string {
  const presets = ui.calendar.admin.access.presets;
  switch (detectResourceAccessPreset(flags)) {
    case 'none':
      return presets.noneHint;
    case 'book':
      return presets.bookHint;
    case 'manage':
      return presets.manageHint;
    case 'full':
      return presets.fullHint;
  }
}

/** Права общего доступа «Все сотрудники» из DTO `ResourceTypeAccess`. */
export function getResourceEveryoneFlags(access: ResourceTypeAccess): ResourceAccessFlags {
  return {
    book: access.book.mode === 'all',
    manageResources: access.manageResources.mode === 'all',
  };
}

/** Все сотрудники уже имеют полный доступ (и бронирование, и управление ресурсами). */
export function isResourceEveryoneFull(flags: ResourceAccessFlags): boolean {
  return flags.book && flags.manageResources;
}

/** Стартовый пресет при добавлении нового субъекта выше уровня «Все сотрудники». */
export function defaultResourcePresetForSubject(
  everyone: ResourceAccessFlags,
): ResourceAccessPresetId {
  if (everyone.book && !everyone.manageResources) return 'full';
  if (!everyone.book && everyone.manageResources) return 'full';
  return 'book';
}

/** Возвращает ключ массива ID в `ResourceAccessRule` по виду субъекта. */
function fieldOfKind(kind: ResourceSubjectKind): 'roleIds' | 'departmentIds' | 'userIds' {
  if (kind === 'role') return 'roleIds';
  if (kind === 'department') return 'departmentIds';
  return 'userIds';
}

/** Собирает уникальный список всех субъектов с особыми правами. */
export function extractResourceAccessSubjects(
  access: ResourceTypeAccess,
): ResourceAccessSubjectEntry[] {
  const everyone = getResourceEveryoneFlags(access);
  const map = new Map<string, ResourceAccessSubjectEntry>();

  const register = (kind: ResourceSubjectKind, id: string, action: ResourceAccessAction) => {
    const key = `${kind}:${id}`;
    const existing = map.get(key) ?? {
      kind,
      id,
      effectiveFlags: { book: everyone.book, manageResources: everyone.manageResources },
    };
    existing.effectiveFlags = { ...existing.effectiveFlags, [action]: true };
    map.set(key, existing);
  };

  for (const action of RESOURCE_ACCESS_ACTIONS) {
    const rule = access[action];
    if (rule.mode !== 'restricted') continue;
    for (const id of rule.roleIds) register('role', id, action);
    for (const id of rule.departmentIds) register('department', id, action);
    for (const id of rule.userIds) register('user', id, action);
  }

  return [...map.values()];
}

/** Обновляет одно правило при смене флага общего доступа «Все сотрудники». */
function applyEveryoneRule(rule: ResourceAccessRule, allowAll: boolean): ResourceAccessRule {
  if (allowAll) {
    return { mode: 'all', roleIds: [], departmentIds: [], userIds: [] };
  }
  if (rule.mode === 'restricted') return rule;
  return { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] };
}

/** Применяет новые флаги общего доступа «Все сотрудники». */
export function applyResourceEveryoneFlags(
  access: ResourceTypeAccess,
  flags: ResourceAccessFlags,
): ResourceTypeAccess {
  return {
    book: applyEveryoneRule(access.book, flags.book),
    manageResources: applyEveryoneRule(access.manageResources, flags.manageResources),
  };
}

/** Добавляет или убирает ID субъекта в массиве правила доступа. */
function updateRuleSubject(
  rule: ResourceAccessRule,
  kind: ResourceSubjectKind,
  id: string,
  granted: boolean,
): ResourceAccessRule {
  if (rule.mode === 'all') return rule;
  const field = fieldOfKind(kind);
  const current = rule[field];
  const next = granted
    ? current.includes(id)
      ? current
      : [...current, id]
    : current.filter((item) => item !== id);
  return { ...rule, [field]: next };
}

/** Применяет новые права для конкретного субъекта (роли, подразделения или сотрудника). */
export function applyResourceSubjectFlags(
  access: ResourceTypeAccess,
  kind: ResourceSubjectKind,
  id: string,
  flags: ResourceAccessFlags,
): ResourceTypeAccess {
  return {
    book: updateRuleSubject(access.book, kind, id, flags.book),
    manageResources: updateRuleSubject(access.manageResources, kind, id, flags.manageResources),
  };
}

/** Полностью удаляет субъект из списка особых прав типа ресурса. */
export function removeResourceAccessSubject(
  access: ResourceTypeAccess,
  kind: ResourceSubjectKind,
  id: string,
): ResourceTypeAccess {
  return applyResourceSubjectFlags(access, kind, id, { book: false, manageResources: false });
}
