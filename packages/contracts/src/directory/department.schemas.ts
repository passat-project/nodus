import { z } from 'zod';

/**
 * Подразделения (directory.Department) — дерево управленческой оргструктуры
 * (по ней работают БП и задачи). Юридические справочники удалены миграцией
 * #1060: `kind=legal` остаётся legacy-значением enum в ответных схемах, в
 * запросах (создание, дерево) отклоняется.
 * У подразделения — руководитель (headId) и ЗАМЕСТИТЕЛИ (связь
 * `department_deputies`, #817): несколько человек, порядок — порядок добавления.
 */

export const orgUnitKindSchema = z.enum(['management', 'legal']);
export type OrgUnitKind = z.infer<typeof orgUnitKindSchema>;

export const departmentSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  kind: orgUnitKindSchema,
  parentId: z.uuid().nullable(),
  headId: z.uuid().nullable(),
  /** Заместители в порядке назначения (связь `department_deputies`). */
  deputyIds: z.array(z.uuid()),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});

export type Department = z.infer<typeof departmentSchema>;

/** Заместитель подразделения с денормализованным именем для UI. */
export const departmentDeputySchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
});

export type DepartmentDeputy = z.infer<typeof departmentDeputySchema>;

/** Узел дерева оргструктуры (рекурсивный) с денормализованными именами для UI. */
export const departmentNodeSchema: z.ZodType<DepartmentNode> = z.lazy(() =>
  departmentSchema.extend({
    headName: z.string().nullable(),
    deputies: z.array(departmentDeputySchema),
    /** Число активных сотрудников, прикреплённых к подразделению (не рекурсивно). */
    memberCount: z.number().int().nonnegative(),
    children: z.array(departmentNodeSchema),
  }),
);

export interface DepartmentNode extends Department {
  headName: string | null;
  deputies: DepartmentDeputy[];
  memberCount: number;
  children: DepartmentNode[];
}

/**
 * Запрос дерева оргструктуры (UI «Подразделения», #84): управленческая
 * структура. Юридические справочники удалены (#1060); `legal` — legacy в
 * ответных схемах, но не в запросах.
 */
export const departmentTreeQuerySchema = z.object({
  kind: z.literal('management').default('management'),
});

export type DepartmentTreeQuery = z.infer<typeof departmentTreeQuerySchema>;

export const createDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(256),
  /** Только управленческая структура: юридические справочники удалены (#1060). */
  kind: z.literal('management').default('management'),
  parentId: z.uuid().nullable().default(null),
  headId: z.uuid().nullable().default(null),
  /** Ни одного: пустой массив — «без заместителей» (значение по умолчанию). */
  deputyIds: z.array(z.uuid()).default([]),
  sortOrder: z.number().int().min(0).default(0),
});

export type CreateDepartmentDto = z.infer<typeof createDepartmentSchema>;

/**
 * Правка подразделения: только присланные поля. Не `createDepartmentSchema.partial()`
 * — Zod 4 подставляет `.default()` и в необязательные поля, поэтому PATCH с одним
 * `name` затирал родителя, руководителя, заместителей, вид и порядок (#492, урок #379).
 * Пустое тело отклоняется: правка без полей — ошибка клиента, а не no-op.
 * `deputyIds` — ПОЛНЫЙ набор заместителей (пустой массив снимает всех); отсутствие
 * ключа набор не трогает. Дубли отсекает сервис (порядок первого вхождения).
 * kind НЕ входит: вид структуры неизменяем после создания — переключение
 * management↔legal «усыпляло»/реактивировало привязки ролей в обход bind (#490);
 * права подразделения считает только management-цепочка. Неизвестные ключи
 * zod отбрасывает.
 *
 * `parentId: null` у не-корня — не открепление в корень, а ошибка
 * (`DIRECTORY_DEPARTMENT_ROOT_FORBIDDEN`, 409): корень структуры один,
 * у главной карточки компании родителя нет вовсе (#982).
 */
export const updateDepartmentSchema = z
  .object({
    name: z.string().trim().min(1).max(256).optional(),
    parentId: z.uuid().nullable().optional(),
    headId: z.uuid().nullable().optional(),
    deputyIds: z.array(z.uuid()).optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'at least one field required' });

export type UpdateDepartmentDto = z.infer<typeof updateDepartmentSchema>;
