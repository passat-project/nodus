import { z } from 'zod';

/**
 * Контракты модуля auth: логин, токены, сессии, смена пароля.
 * Правила паролей — по навыку auth-password-hashing (Argon2id + zod на границе).
 */

/**
 * Email на ВХОДЕ (логин, создание сотрудника, приглашение): обрезка пробелов
 * и нижний регистр ДО проверки формата — адрес один независимо от того, как
 * его набрали (`Ivanov@nodus.by` ≡ `ivanov@nodus.by`, #321). В БД хранится
 * только нормализованная форма (CHECK `users_email_normalized`), поэтому
 * обычный unique-индекс `users.email` уже без учёта регистра. Ответы API
 * отдают сохранённое значение — схемы ответов остаются `z.email()`.
 */
/** Адрес эл. почты: RFC 5321 ограничивает длину 254 символами — без лимита
 *  поле принимало бы строку до лимита тела запроса и возвращалось бы в каждом
 *  списке/карточке (замечание security-ревью #460). */
export const emailInputSchema = z.string().trim().toLowerCase().max(254).check(z.email());

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/** Нарушения политики пароля в порядке показа пользователю. Один источник для
 *  формы установки пароля: сервер отдаёт только общий `VALIDATION_FAILED`. */
type PasswordClassRule = 'lower' | 'upper' | 'digit' | 'special';
export type PasswordRule = 'too-short' | 'too-long' | PasswordClassRule;

const PASSWORD_CLASS_RULES: readonly { rule: PasswordClassRule; pattern: RegExp }[] = [
  { rule: 'lower', pattern: /[a-z]/ },
  { rule: 'upper', pattern: /[A-Z]/ },
  { rule: 'digit', pattern: /\d/ },
  // Спецсимвол — знак пунктуации/символ: не буква, не цифра и не пробел
  // (#101). Кириллица и эмодзи тоже не считаются «спецсимволом» по классу
  // \p{L}/\p{N}; пробел разрешён в пароле, но требованием не закрывается.
  { rule: 'special', pattern: /[^\p{L}\p{N}\s]/u },
];

export function passwordRuleViolations(password: string): PasswordRule[] {
  const violations: PasswordRule[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) violations.push('too-short');
  if (password.length > PASSWORD_MAX_LENGTH) violations.push('too-long');
  for (const { rule, pattern } of PASSWORD_CLASS_RULES) {
    if (!pattern.test(password)) violations.push(rule);
  }
  return violations;
}

/** Политика паролей: 12+ символов, верхний/нижний регистр, цифра, спецсимвол. */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, { message: 'Password must be at least 12 characters' })
  .max(PASSWORD_MAX_LENGTH)
  .regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\p{L}\p{N}\s])/u, {
    message: 'Password must contain uppercase, lowercase, number, and special character',
  });

export const loginSchema = z.object({
  email: emailInputSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

export type LoginDto = z.infer<typeof loginSchema>;

/**
 * Ответ логина/обновления. Refresh-токен в теле НЕ передаётся —
 * он живёт в httpOnly-cookie `nodus_refresh` (path=/api/v1/auth).
 */
export const authTokensSchema = z.object({
  accessToken: z.string().min(1),
  /** Срок жизни access-токена в секундах; клиент обновляет заранее. */
  expiresIn: z.number().int().positive(),
  /** Кому выпущен токен (#747). Refresh-cookie — общая на браузер: другая
   *  вкладка могла выйти из A и войти в B, и сервер вернёт токен B. Клиент
   *  сверяет это поле с текущим актёром и не применяет чужой токен. */
  userId: z.uuid(),
});

export type AuthTokens = z.infer<typeof authTokensSchema>;

export const changePasswordSchema = z.object({
  oldPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: passwordSchema,
});

export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;

/** Сессия в списке «Мои сессии» (без хэшей токенов). */
export const sessionInfoSchema = z.object({
  id: z.uuid(),
  userAgent: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  /** Текущая сессия запроса (её нельзя отозвать через revoke — только logout). */
  current: z.boolean(),
});

export type SessionInfo = z.infer<typeof sessionInfoSchema>;

/**
 * Публичные возможности экрана входа (`GET /api/v1/auth/capabilities`, #1486):
 * сообщает, подключена ли на сервере системная почта для самостоятельного сброса пароля.
 */
export const authCapabilitiesSchema = z.object({
  passwordResetByEmail: z.boolean(),
});

export type AuthCapabilities = z.infer<typeof authCapabilitiesSchema>;

/** Срок действия одного включения «Режима администратора» в секундах (60 минут, #2018). */
export const ADMIN_MODE_TTL_SECONDS = 3600;

/** Тело запроса `POST /api/v1/auth/admin-mode/enable` (#2018): подтверждение текущим паролем. */
export const enableAdminModeSchema = z.object({
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

export type EnableAdminModeDto = z.infer<typeof enableAdminModeSchema>;

/**
 * Ответ `POST /api/v1/auth/admin-mode/enable` и `POST /api/v1/auth/admin-mode/disable` (#2018):
 * свежий access-токен текущей сессии и состояние режима администратора.
 */
export const adminModeStatusSchema = z.object({
  accessToken: z.string().min(1),
  /** Фактический TTL выданного access-токена в секундах (`min(accessTtlSeconds, remaining)`). */
  expiresIn: z.number().int().positive(),
  userId: z.uuid(),
  /** Момент истечения режима администратора (ISO UTC) или `null` после выключения. */
  adminModeUntil: z.iso.datetime().nullable(),
  /** Признак активного серверного надзора (`ADMIN_SUPERVISION_EMAILS`). */
  adminSupervision: z.boolean(),
});

export type AdminModeStatus = z.infer<typeof adminModeStatusSchema>;
