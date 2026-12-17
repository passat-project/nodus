/**
 * Строки экрана входа и самостоятельного восстановления пароля (#4, #1486, I15).
 * Вынесены из `ru.ts` по правилу I5 (≤ 300 строк).
 */
export const authStrings = {
  title: 'Nodus',
  subtitle: 'Вход в корпоративный портал',
  email: 'Рабочая почта',
  password: 'Пароль',
  /** Без слова «пароль», чтобы Playwright `getByLabel('Пароль')` не конфликтовал с кнопкой (#1641). */
  showPassword: 'Показать символы',
  submit: 'Войти',
  submitting: 'Входим…',
  fallbackError: 'Не удалось войти, попробуйте ещё раз',
  /** Самостоятельный сброс пароля («Забыли пароль?», #1486, В2–В3). */
  forgotPasswordLink: 'Забыли пароль?',
  forgotPasswordDisabledHint:
    'Сброс пароля по почте не подключён. Обратитесь к администратору портала.',
  forgotPasswordTitle: 'Восстановление пароля',
  forgotPasswordLead:
    'Укажите рабочую почту — отправим одноразовую ссылку для установки нового пароля.',
  forgotPasswordEmailPlaceholder: 'name@company.by',
  forgotPasswordSubmit: 'Отправить ссылку',
  forgotPasswordSubmitting: 'Отправляем…',
  forgotPasswordBackToLogin: 'Вернуться ко входу',
  forgotPasswordSentTitle: 'Проверьте почту',
  forgotPasswordSentBodyPrefix: 'Если учётная запись с адресом',
  forgotPasswordSentBodySuffix:
    'активна, мы отправили письмо со ссылкой для сброса пароля. Ссылка действует 1 час.',
  forgotPasswordSentSpamHint: 'Если письма нет, проверьте папку «Спам».',
  forgotPasswordResend: 'Отправить повторно',
  forgotPasswordResendWaitPrefix: 'Отправить повторно через',
  forgotPasswordResendWaitUnit: 'с',
  forgotPasswordRateLimited: 'Слишком много запросов. Повторите попытку через несколько минут.',
  forgotPasswordLoadError: 'Не удалось проверить доступность восстановления пароля.',
  forgotPasswordRetry: 'Повторить',
  forgotPasswordRequestError: 'Не удалось отправить запрос, попробуйте ещё раз.',
  forgotPasswordInvalidEmail: 'Укажите корректный адрес рабочей почты.',
} as const;
