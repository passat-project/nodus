import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../database/transaction-runner.js';

/** Подразделение для показа ссылки (Р6): имя и признак активности —
 *  архивное подразделение у старого значения остаётся читаемым. */
export interface DepartmentRef {
  id: string;
  name: string;
  isActive: boolean;
}

/**
 * Порт чтения оргструктуры (ADR-0012): модулю задач нужно «кто мои
 * подчинённые» для видимости задач (канон Битрикса: руководитель видит
 * задачи подчинённых), но users/departments принадлежат directory — прямой
 * доступ из чужих репозиториев запрещён (I3/I6). Первый потребитель — tasks
 * (#37); реализация — core/ports/org-structure.provider.ts.
 */
export interface OrgStructureReader {
  /** Все активные подчинённые сотрудника (без него самого, `status = 'active'`):
   *  по цепочке прямых руководителей (`manager_id` вниз на любую глубину),
   *  члены управленческих подразделений (с дочерними), где он руководитель, и
   *  рядовый состав собственного подразделения + все активные сотрудники дочерних
   *  подразделений, где он заместитель (начальник и другие замы того же отдела
   *  подчинёнными заместителя не считаются). */
  subordinateIds(userId: string): Promise<string[]>;

  /** Все активные сотрудники того же управленческого подразделения, что и `userId`
   *  (`u.department_id = my_dept.id`; `head_id` из другого отдела намеренно не включается,
   *  #1961). Пустой массив, если у сотрудника нет активного управленческого подразделения. */
  departmentColleagueIds?(userId: string, tx?: TransactionClient): Promise<string[]>;

  /** Управленческое подразделение сотрудника (#431, Р5): значение по
   *  умолчанию «подразделение автора» и валидация типа «Подразделение».
   *  null — сотрудник без действующего управленческого подразделения. */
  departmentOf(userId: string, tx?: TransactionClient): Promise<string | null>;

  /** Управленческие подразделения пачки сотрудников одним запросом (#1319):
   *  `Map<userId, departmentId | null>` (null, если отдел не задан, архивен или юридический). */
  departmentsOf?(
    userIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string | null>>;

  /** Цепочка активных управленческих подразделений сотрудника снизу вверх
   *  (сам отдел + все предки, без циклов, глубина ≤ 32; #1208). Пустой массив,
   *  если у сотрудника нет активного управленческого подразделения. */
  departmentAncestorIds(userId: string, tx?: TransactionClient): Promise<string[]>;

  /** Подразделения по id — пачкой для DTO (Р6); отсутствующие пропущены. */
  departmentRefs(ids: readonly string[], tx?: TransactionClient): Promise<DepartmentRef[]>;

  /** Руководители подразделений пачкой (#436, «задание руководителю
   *  отмеченного подразделения»): `Map<подразделение, руководитель>`. Берётся
   *  то же поле, что у `managerChainOf` (`departments.head_id`), но без подъёма
   *  по дереву; архивное подразделение и уволенный руководитель пары не дают —
   *  исполнителя по такому правилу нет (окно попросит выбрать, шаг без окна
   *  откажет `people_empty`). */
  headsOf(departmentIds: readonly string[], tx?: TransactionClient): Promise<Map<string, string>>;

  /** Цепочка руководителей вверх (#441, ADR-0025 §3): `managerId`, иначе
   *  руководитель подразделения (management), иначе руководитель родительского
   *  — без циклов и самоссылки, глубина ≤ 32; ближайший руководитель первым,
   *  сам сотрудник в цепочку не входит; уволенные пропускаются (шаг идёт выше). */
  managerChainOf(userId: string, tx?: TransactionClient): Promise<string[]>;

  /** Ближайшие активные руководители пачки сотрудников (#433, В4): один
   *  рекурсивный CTE, `Map<сотрудник, руководитель>`; нет пары — руководителя
   *  нет (источник `manager_of` вакантен). */
  managersOf(userIds: readonly string[], tx?: TransactionClient): Promise<Map<string, string>>;
}

export const ORG_STRUCTURE_READER: InjectionToken = 'ORG_STRUCTURE_READER';
