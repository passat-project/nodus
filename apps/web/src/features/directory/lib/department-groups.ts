import type { DepartmentNode, UserListItem } from '@nodus/contracts';
import { filterWithLayoutFallback } from '@nodus/contracts';

/**
 * Группы правой панели подразделения (#768, вердикт владельца 03.12.2026):
 * «Руководитель» (ровно один человек; нет — группы нет), «Заместители» (все
 * замы, #817; нет — группы нет) и «Подчинённые» (все остальные активные
 * члены). Раньше руководитель и замы жили одной группой «Руководители» с
 * подписями ролей справа — подписи съедали ширину имени; теперь роль читается
 * из заголовка группы, а строка отдаёт место ФИО и должности.
 *
 * В главной карточке компании в «Подчинённые» дополнительно входят сотрудники
 * без управленческого подразделения и с архивным — отображение, данные не
 * переписываются. Секции по `managerId` в панели нет. В структуре видны только
 * активные сотрудники; уволенный руководитель/зам группу не показывает.
 */
export interface StructurePanelGroups {
  /** Руководитель подразделения; null — не назначен, уволен или не загружен. */
  head: UserListItem | null;
  /** Заместители (#817): активные, без дублей и без руководителя. */
  deputies: UserListItem[];
  /** Остальные активные члены; в главной карточке — ещё без подразделения/с архивным. */
  subordinates: UserListItem[];
}

export function structurePanelGroups(
  node: DepartmentNode,
  users: readonly UserListItem[],
  opts: {
    /** Первый корень дерева — главная карточка компании. */
    mainCard: boolean;
    /** Id активных отделов: остальные ссылки считаются архивными. */
    activeDepartmentIds: ReadonlySet<string>;
    /** Живой поиск панели: ФИО или должность. */
    query?: string;
  },
): StructurePanelGroups {
  const active = users.filter((user) => user.status === 'active');
  const head =
    node.headId !== null ? (active.find((user) => user.id === node.headId) ?? null) : null;

  const seenDeputies = new Set<string>(head ? [head.id] : []);
  const deputies = node.deputyIds
    .map((deputyId) => active.find((user) => user.id === deputyId))
    .filter((user): user is UserListItem => {
      if (user === undefined || seenDeputies.has(user.id)) return false;
      seenDeputies.add(user.id);
      return true;
    });

  const leaderIds = new Set<string>([
    ...(head ? [head.id] : []),
    ...deputies.map((user) => user.id),
  ]);
  const members = active.filter((user) => user.departmentId === node.id);
  const orphans = opts.mainCard
    ? active.filter(
        (user) => !user.departmentId || !opts.activeDepartmentIds.has(user.departmentId),
      )
    : [];

  const seen = new Set<string>();
  const subordinates = [...members, ...orphans].filter((user) => {
    if (leaderIds.has(user.id) || seen.has(user.id)) return false;
    seen.add(user.id);
    return true;
  });

  const q = opts.query?.trim() ?? '';
  if (!q) {
    return { head, deputies, subordinates };
  }

  // Предикат совпадения участника по ФИО или должности.
  const matchesUser = (user: UserListItem, needle: string) =>
    user.displayName.toLowerCase().includes(needle) ||
    (user.positionName ?? '').toLowerCase().includes(needle);

  // Единый fallback по раскладке на всю панель: при наличии прямого совпадения
  // хотя бы в одной группе переключённая раскладка не срабатывает.
  const tagged = [
    ...(head ? [{ role: 'head' as const, user: head }] : []),
    ...deputies.map((user) => ({ role: 'deputy' as const, user })),
    ...subordinates.map((user) => ({ role: 'subordinate' as const, user })),
  ];
  const matched = filterWithLayoutFallback(tagged, q, (entry, needle) =>
    matchesUser(entry.user, needle),
  );

  return {
    head: matched.find((entry) => entry.role === 'head')?.user ?? null,
    deputies: matched.filter((entry) => entry.role === 'deputy').map((entry) => entry.user),
    subordinates: matched
      .filter((entry) => entry.role === 'subordinate')
      .map((entry) => entry.user),
  };
}
