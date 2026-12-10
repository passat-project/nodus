import { z } from 'zod';

/**
 * Именованные роли типа проекта (#38 п.13, ADR-0065 п.10, ADR-0030 п.4).
 *
 * Роль — это атрибут проекта типа «Сотрудник» (`FieldDefinition.type === 'user'`),
 * привязанный к типу проекта (`field_bindings`). Отдельного справочника ролей нет.
 * Источник по умолчанию живёт в настройках типа проекта и НЕ копируется в проект:
 * смена руководителя подразделения или сотрудника сразу действует во всех проектах.
 * Если в конкретном проекте в этом атрибуте назначен свой сотрудник, берётся он.
 */

/** Лимит именованных ролей на один тип проекта. */
export const PROJECT_ROLE_LIMITS = {
  maxPerType: 50,
  nameMax: 120,
} as const;

/** Источник исполнителя по умолчанию для именованной роли типа проекта. */
export const projectRoleSourceSchema = z.discriminatedUnion('kind', [
  /** Источник пока не задан (например, в базовом посеве до настройки оргструктуры). */
  z.object({ kind: z.literal('none') }).strict(),
  /** Руководитель выбранного подразделения оргструктуры. */
  z.object({ kind: z.literal('department_head'), departmentId: z.uuid() }).strict(),
  /** Конкретный активный сотрудник. */
  z.object({ kind: z.literal('user'), userId: z.uuid() }).strict(),
  /**
   * Присутствующий сотрудник подразделения (с учётом модуля отсутствий, ADR-0057):
   * руководитель, если он на месте, иначе первый присутствующий по алфавиту.
   */
  z.object({ kind: z.literal('present_in_department'), departmentId: z.uuid() }).strict(),
]);
export type ProjectRoleSource = z.infer<typeof projectRoleSourceSchema>;

/** Идентификатор роли типа проекта. */
export const projectTypeRoleIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/, 'invalid project role id');

/** Описание одной именованной роли типа проекта. */
export const projectTypeRoleSchema = z
  .object({
    /** Устойчивый идентификатор записи роли в типе проекта. */
    id: projectTypeRoleIdSchema,
    /** Идентификатор атрибута проекта типа `user` (`field_definitions.id`). */
    fieldId: z.uuid(),
    /** Название роли (синхронизируется с именем атрибута для отображения). */
    name: z.string().trim().min(1).max(PROJECT_ROLE_LIMITS.nameMax),
    /** Живой источник исполнителя по умолчанию (не копируется в проекты). */
    source: projectRoleSourceSchema,
    /** Показывать ли атрибут роли в форме проекта. */
    showInForm: z.boolean().default(true),
  })
  .strict();
export type ProjectTypeRole = z.infer<typeof projectTypeRoleSchema>;

/** Список именованных ролей типа проекта без дублей по `id` и `fieldId`. */
export const projectTypeRolesSchema = z
  .array(projectTypeRoleSchema)
  .max(PROJECT_ROLE_LIMITS.maxPerType)
  .superRefine((roles, ctx) => {
    const ids = new Set<string>();
    const fields = new Set<string>();
    for (const [index, role] of roles.entries()) {
      if (ids.has(role.id)) {
        ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'duplicate role id' });
      }
      ids.add(role.id);
      if (fields.has(role.fieldId)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'fieldId'],
          message: 'duplicate role fieldId',
        });
      }
      fields.add(role.fieldId);
    }
  });
export type ProjectTypeRoles = z.infer<typeof projectTypeRolesSchema>;

/** Тело создания новой роли типа проекта (создаёт или привязывает атрибут типа `user`). */
export const createProjectTypeRoleBodySchema = z
  .object({
    /** Название роли (и нового атрибута типа «Сотрудник», если `fieldId` не передан). */
    name: z.string().trim().min(1).max(PROJECT_ROLE_LIMITS.nameMax),
    /** Существующий атрибут типа `user` (опционально; если не задан — создаётся новый). */
    fieldId: z.uuid().optional(),
    /** Источник по умолчанию. */
    source: projectRoleSourceSchema.default({ kind: 'none' }),
    /** Показывать ли роль в форме проекта. */
    showInForm: z.boolean().default(true),
  })
  .strict();
export type CreateProjectTypeRoleBody = z.infer<typeof createProjectTypeRoleBodySchema>;

/** Тело обновления роли типа проекта. */
export const updateProjectTypeRoleBodySchema = z
  .object({
    name: z.string().trim().min(1).max(PROJECT_ROLE_LIMITS.nameMax).optional(),
    source: projectRoleSourceSchema.optional(),
    showInForm: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type UpdateProjectTypeRoleBody = z.infer<typeof updateProjectTypeRoleBodySchema>;

/** Сводка использования роли типа проекта в схемах (защита удаления, #38 п.20). */
export const projectTypeRoleUsageResponseSchema = z.object({
  roleId: projectTypeRoleIdSchema,
  fieldId: z.uuid(),
  projectTypes: z.array(z.object({ id: z.uuid(), name: z.string() })),
  projects: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type ProjectTypeRoleUsageResponse = z.infer<typeof projectTypeRoleUsageResponseSchema>;

/** Толерантное чтение ролей типа проекта из JSONB. */
export function projectTypeRolesOf(raw: unknown): ProjectTypeRole[] {
  const parsed = projectTypeRolesSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}
