import {
  EMPTY_REGISTRY_ACCESS_RULE,
  ui,
  type RegistryAccess,
  type RegistryAccessRule,
} from '@nodus/contracts';

/** Ключ операции в матрице прав доступа реестра (#636). */
export type AccessActionKey = keyof RegistryAccess;

/** Тип субъекта в правиле доступа: роль, подразделение или конкретный сотрудник. */
export type AccessSubjectKind = 'role' | 'department' | 'user';

/** Набор булевых разрешений по операциям реестра. */
export type AccessGrantFlags = Record<AccessActionKey, boolean>;

/** Быстрый уровень доступа (пресет) в выпадающем меню прав. */
export type AccessPresetId = 'none' | 'view' | 'create' | 'edit' | 'full';

/** Строка списка особых прав конкретного субъекта (роли, подразделения или сотрудника). */
export interface AccessSubjectEntry {
  kind: AccessSubjectKind;
  id: string;
  /** Права, выданные субъекту напрямую (для restricted-операций). */
  directFlags: AccessGrantFlags;
  /** Итоговые права субъекта с учётом общего доступа «Все сотрудники». */
  effectiveFlags: AccessGrantFlags;
}

/** Порядок операций реестра в UI и расчётах прав (#636, #557). */
export const ACCESS_ACTION_KEYS: readonly AccessActionKey[] = [
  'view',
  'create',
  'edit',
  'delete',
  'annul',
];

/** Безопасно возвращает правило доступа по операции (для опционального `annul` — закрытое). */
function ruleOf(access: RegistryAccess, action: AccessActionKey): RegistryAccessRule {
  return access[action] ?? EMPTY_REGISTRY_ACCESS_RULE;
}

/** Возвращает true, если правило пустое и закрытое (`restricted` без субъектов). */
function isEmptyRestrictedRule(rule: RegistryAccessRule): boolean {
  return (
    rule.mode === 'restricted' &&
    rule.roleIds.length === 0 &&
    rule.departmentIds.length === 0 &&
    rule.userIds.length === 0
  );
}

/** Порядок сортировки типов субъектов в списке особых прав. */
const SUBJECT_KIND_ORDER: Record<AccessSubjectKind, number> = {
  role: 0,
  department: 1,
  user: 2,
};

/** Сопоставление типа субъекта с полем массива идентификаторов в `RegistryAccessRule`. */
const FIELD_BY_KIND: Record<AccessSubjectKind, 'roleIds' | 'departmentIds' | 'userIds'> = {
  role: 'roleIds',
  department: 'departmentIds',
  user: 'userIds',
};

/** Возвращает уникальные значения массива с сохранением порядка. */
function uniqueIds(ids: readonly string[]): string[] {
  return Array.from(new Set(ids));
}

/** Добавляет или убирает идентификатор в массиве субъектов правила доступа. */
function setRuleMember(
  rule: RegistryAccessRule,
  kind: AccessSubjectKind,
  id: string,
  present: boolean,
): RegistryAccessRule {
  const field = FIELD_BY_KIND[kind];
  const current = rule[field];
  const exists = current.includes(id);
  if (present === exists) return rule;
  return {
    ...rule,
    [field]: present ? [...current, id] : current.filter((item) => item !== id),
  };
}

/** Вычисляет эффективные права общего доступа «Все сотрудники». */
export function getEveryoneFlags(access: RegistryAccess): AccessGrantFlags {
  const view = access.view.mode === 'all';
  return {
    view,
    create: view && access.create.mode === 'all',
    edit: view && access.edit.mode === 'all',
    delete: view && access.delete.mode === 'all',
    annul: view && ruleOf(access, 'annul').mode === 'all',
  };
}

/** Проверяет, открыт ли всем сотрудникам полный набор CRUD-операций. */
export function isEveryoneFullAccess(everyone: AccessGrantFlags): boolean {
  return ACCESS_ACTION_KEYS.every((action) => everyone[action]);
}

/** Собирает упорядоченный список всех ролей, подразделений и сотрудников с особыми правами. */
export function extractAccessSubjects(access: RegistryAccess): AccessSubjectEntry[] {
  const everyone = getEveryoneFlags(access);
  const directByKey = new Map<
    string,
    { kind: AccessSubjectKind; id: string; flags: AccessGrantFlags }
  >();

  const register = (kind: AccessSubjectKind, id: string, action: AccessActionKey) => {
    const mapKey = `${kind}:${id}`;
    let entry = directByKey.get(mapKey);
    if (!entry) {
      entry = {
        kind,
        id,
        flags: { view: false, create: false, edit: false, delete: false, annul: false },
      };
      directByKey.set(mapKey, entry);
    }
    entry.flags[action] = true;
  };

  for (const action of ACCESS_ACTION_KEYS) {
    const rule = ruleOf(access, action);
    if (rule.mode !== 'restricted') continue;
    for (const id of rule.roleIds) register('role', id, action);
    for (const id of rule.departmentIds) register('department', id, action);
    for (const id of rule.userIds) register('user', id, action);
  }

  return Array.from(directByKey.values())
    .map(({ kind, id, flags: directFlags }) => {
      const view = everyone.view || directFlags.view;
      const effectiveFlags: AccessGrantFlags = {
        view,
        create: view && (everyone.create || directFlags.create),
        edit: view && (everyone.edit || directFlags.edit),
        delete: view && (everyone.delete || directFlags.delete),
        annul: view && (everyone.annul || directFlags.annul),
      };
      return { kind, id, directFlags, effectiveFlags };
    })
    .sort((a, b) => SUBJECT_KIND_ORDER[a.kind] - SUBJECT_KIND_ORDER[b.kind]);
}

/** Определяет, соответствует ли набор прав одному из стандартных пресетов. */
export function detectAccessPreset(flags: AccessGrantFlags): AccessPresetId | 'custom' {
  if (!flags.view) return 'none';
  if (flags.annul) return 'custom';
  if (flags.create && flags.edit && flags.delete) return 'full';
  if (flags.create && flags.edit && !flags.delete) return 'edit';
  if (flags.create && !flags.edit && !flags.delete) return 'create';
  if (!flags.create && !flags.edit && !flags.delete) return 'view';
  return 'custom';
}

/** Возвращает набор булевых прав для выбранного быстрого пресета. */
export function presetToFlags(preset: AccessPresetId): AccessGrantFlags {
  switch (preset) {
    case 'none':
      return { view: false, create: false, edit: false, delete: false, annul: false };
    case 'view':
      return { view: true, create: false, edit: false, delete: false, annul: false };
    case 'create':
      return { view: true, create: true, edit: false, delete: false, annul: false };
    case 'edit':
      return { view: true, create: true, edit: true, delete: false, annul: false };
    case 'full':
      return { view: true, create: true, edit: true, delete: true, annul: false };
  }
}

/** Подбирает разумный стартовый пресет для нового субъекта (строго шире общего доступа). */
export function defaultPresetForNewSubject(everyone: AccessGrantFlags): AccessPresetId {
  if (!everyone.view) return 'view';
  if (!everyone.create) return 'create';
  if (!everyone.edit) return 'edit';
  return 'full';
}

/** Возвращает короткую человеческую подпись набора прав для триггера выпадающего меню. */
export function describeGrantLevel(flags: AccessGrantFlags): string {
  const t = ui.registries.access;
  const preset = detectAccessPreset(flags);
  if (preset !== 'custom') return t.presets[preset];
  const parts = ACCESS_ACTION_KEYS.filter((action) => flags[action]).map(
    (action) => t.actionsShort[action],
  );
  return parts.length > 0 ? parts.join(', ') : t.presets.none;
}

/** Возвращает пояснение под строкой «Все сотрудники» для текущего общего доступа. */
export function describeEveryoneHint(flags: AccessGrantFlags): string {
  const t = ui.registries.access;
  switch (detectAccessPreset(flags)) {
    case 'none':
      return t.everyoneHintNone;
    case 'view':
      return t.everyoneHintView;
    case 'create':
      return t.everyoneHintCreate;
    case 'edit':
      return t.everyoneHintEdit;
    case 'full':
      return t.everyoneHintFull;
    case 'custom':
      return t.everyoneHintCustom;
  }
}

/**
 * Нормализует набор прав с учётом зависимости от просмотра:
 * - любое право изменения требует просмотра;
 * - без просмотра остальные права не действуют.
 */
function normalizeGrantFlags(
  flags: AccessGrantFlags,
  changedAction: AccessActionKey | null,
): AccessGrantFlags {
  if (changedAction === 'view' && !flags.view) {
    return { view: false, create: false, edit: false, delete: false, annul: false };
  }
  const view = flags.view || flags.create || flags.edit || flags.delete || flags.annul;
  return {
    view,
    create: flags.create,
    edit: flags.edit,
    delete: flags.delete,
    annul: flags.annul,
  };
}

/**
 * Обновляет права общего доступа «Все сотрудники».
 * При закрытии общего просмотра (`all → restricted`) автоматически переносит
 * существующих субъектов из остальных правил в `view`, чтобы не сломать их доступ.
 */
export function applyEveryoneFlags(
  access: RegistryAccess,
  rawFlags: AccessGrantFlags,
  changedAction: AccessActionKey | null = null,
): RegistryAccess {
  const nextFlags = normalizeGrantFlags(rawFlags, changedAction);
  const narrowingView = access.view.mode === 'all' && !nextFlags.view;
  const annulRule = ruleOf(access, 'annul');

  // При закрытии общего просмотра сохраняем видимость всем, кому уже выданы отдельные права.
  const preservedViewRoleIds = narrowingView
    ? uniqueIds([
        ...access.view.roleIds,
        ...access.create.roleIds,
        ...access.edit.roleIds,
        ...access.delete.roleIds,
        ...annulRule.roleIds,
      ])
    : access.view.roleIds;
  const preservedViewDepartmentIds = narrowingView
    ? uniqueIds([
        ...access.view.departmentIds,
        ...access.create.departmentIds,
        ...access.edit.departmentIds,
        ...access.delete.departmentIds,
        ...annulRule.departmentIds,
      ])
    : access.view.departmentIds;
  const preservedViewUserIds = narrowingView
    ? uniqueIds([
        ...access.view.userIds,
        ...access.create.userIds,
        ...access.edit.userIds,
        ...access.delete.userIds,
        ...annulRule.userIds,
      ])
    : access.view.userIds;

  const updateRule = (action: AccessActionKey): RegistryAccessRule => {
    if (nextFlags[action]) {
      return { mode: 'all', roleIds: [], departmentIds: [], userIds: [] };
    }
    if (action === 'view') {
      return {
        mode: 'restricted',
        roleIds: preservedViewRoleIds,
        departmentIds: preservedViewDepartmentIds,
        userIds: preservedViewUserIds,
      };
    }
    const prev = ruleOf(access, action);
    return {
      mode: 'restricted',
      roleIds: prev.roleIds,
      departmentIds: prev.departmentIds,
      userIds: prev.userIds,
    };
  };

  const nextAnnul = updateRule('annul');
  return {
    view: updateRule('view'),
    create: updateRule('create'),
    edit: updateRule('edit'),
    delete: updateRule('delete'),
    ...(access.annul !== undefined || !isEmptyRestrictedRule(nextAnnul)
      ? { annul: nextAnnul }
      : {}),
  };
}

/**
 * Обновляет права конкретного субъекта (роли, подразделения или сотрудника).
 * Для операций, уже открытых всем сотрудникам (`mode === 'all'`), правило остаётся общим.
 */
export function applySubjectFlags(
  access: RegistryAccess,
  kind: AccessSubjectKind,
  id: string,
  rawFlags: AccessGrantFlags,
  changedAction: AccessActionKey | null = null,
): RegistryAccess {
  const nextFlags = normalizeGrantFlags(rawFlags, changedAction);
  const updateRule = (action: AccessActionKey): RegistryAccessRule => {
    const rule = ruleOf(access, action);
    if (rule.mode === 'all') return rule;
    return setRuleMember(rule, kind, id, nextFlags[action]);
  };
  const nextAnnul = updateRule('annul');
  return {
    view: updateRule('view'),
    create: updateRule('create'),
    edit: updateRule('edit'),
    delete: updateRule('delete'),
    ...(access.annul !== undefined || !isEmptyRestrictedRule(nextAnnul)
      ? { annul: nextAnnul }
      : {}),
  };
}

/** Полностью убирает субъект из всех правил особого доступа реестра. */
export function removeAccessSubject(
  access: RegistryAccess,
  kind: AccessSubjectKind,
  id: string,
): RegistryAccess {
  const nextAnnul = access.annul ? setRuleMember(access.annul, kind, id, false) : undefined;
  return {
    view: setRuleMember(access.view, kind, id, false),
    create: setRuleMember(access.create, kind, id, false),
    edit: setRuleMember(access.edit, kind, id, false),
    delete: setRuleMember(access.delete, kind, id, false),
    ...(nextAnnul !== undefined ? { annul: nextAnnul } : {}),
  };
}
