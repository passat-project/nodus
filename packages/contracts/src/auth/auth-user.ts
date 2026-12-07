import { z } from 'zod';

/**
 * Текущий пользователь запроса (канон — patterns.md: `@GetUser()` + тип `AuthUser`).
 * Наполняется auth-модулем (отдельный issue) из сессии/JWT;
 * `PermissionGuard` проверяет `permissions`.
 */
export const authUserSchema = z.object({
  /** UUID пользователя (directory.User). */
  id: z.uuid(),
  /** Корпоративная почта (логин). */
  email: z.email(),
  /** ФИО для отображения. */
  displayName: z.string().min(1),
  /** Развёрнутый набор прав (роль → permissions на бэке). */
  permissions: z.array(z.string().min(1)),
  /** Включённые модули портала (#52: `projects` и др.) — только в ответе
   *  `/auth/me` (живой FeatureFlagService, НЕ в JWT). */
  modules: z.array(z.string().min(1)).optional(),
  /** Часовой пояс компании (`COMPANY_TIMEZONE`, умолчание `Europe/Minsk`, #437) —
   *  только в ответе `/auth/me`, чтобы календарь и превалидатор «дата не раньше
   *  сегодня» совпадали с сервером на границе суток. */
  companyTimezone: z.string().min(1).optional(),
  /** Текущее управленческое подразделение сотрудника (#437) — только в ответе
   *  `/auth/me` для предзаполнения умолчания «подразделение автора». */
  departmentId: z.uuid().nullable().optional(),
  /** Подписанный URL аватара пользователя (#1299) — только в ответе `/auth/me`
   *  (НЕ в JWT): оптимистичные сообщения и топбар показывают фото сразу после F5. */
  avatarUrl: z.string().nullable().optional(),
});

export type AuthUser = z.infer<typeof authUserSchema>;
