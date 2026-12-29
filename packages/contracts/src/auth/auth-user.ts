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
  /** Есть ли у сотрудника назначенная в БД роль `admin`, позволяющая включить
   *  временный «Режим администратора» (#2018) — только в ответе `/auth/me`. */
  canElevateAdmin: z.boolean().optional(),
  /** Момент окончания активного «Режима администратора» текущей сессии в UTC ISO (#2018)
   *  или `null`, если режим выключен — только в ответе `/auth/me`. */
  adminModeUntil: z.iso.datetime().nullable().optional(),
  /** Активен ли серверный надзор (`ADMIN_SUPERVISION_EMAILS`, доступ к секретным
   *  проектам и конфиденциальным письмам в текущем режиме админа, #2018) — только в `/auth/me`. */
  adminSupervision: z.boolean().optional(),
});

export type AuthUser = z.infer<typeof authUserSchema>;
