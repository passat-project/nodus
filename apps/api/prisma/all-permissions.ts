/**
 * Права системной роли «Администратор». Дублирует каталог `Permission`
 * контрактов намеренно: seed исполняется до сборки contracts
 * (`prisma db seed` в свежем клоне), поэтому импорт из `@nodus/contracts`
 * здесь не годится. Рассинхрон ловит `src/rbac-permissions.test.ts`.
 *
 * `ADMIN_EXCLUDED_PERMISSIONS` — права каталога, которые «Администратор»
 * НЕ получает по умолчанию (#52, #2018): `project.view_secret` и
 * `correspondence.view_confidential` управляются строго сервером через `.env`
 * (`ADMIN_SUPERVISION_EMAILS`) внутри активного «Режима администратора» и не
 * хранятся в `role_permissions`; а публикация в канал проекта — только руководству
 * проекта и точечной выдаче матрицей (`project.channel.post`, Slack
 * announcement-паттерн; миграция 20261105000000 тоже никому не выдаёт).
 */
export const ALL_PERMISSIONS = [
  'core.admin',
  'task.create',
  'task.assign',
  'task.view_department',
  'task.view_all',
  'task.assignee_edit',
  'task.assignee_participants',
  'task.assignee_checklist',
  'task.creator_edit_closed',
  'task.creator_delete',
  'task.edit_department',
  'task.delete_department',
  'task.manage_any',
  'task.override_gate',
  // #496: форс-мажор правки закреплённого поля (окна ввода, замок записи).
  'task.edit_locked',
  'task.export',
  'workflow.manage',
  'directory.read',
  'directory.manage',
  'user.manage',
  'role.manage',
  'dictionary.manage',
  // #55, #1757: `correspondence.register` выдаётся системной роли «Канцелярия» (`office`)
  // и исключено из дефолта «Администратора» (как `absence.approve` #1485);
  // админу оставлено `correspondence.resolve`.
  'correspondence.register',
  'correspondence.resolve',
  // #461: конфиденциальные письма — каталог, никому по умолчанию (В3).
  'correspondence.view_confidential',
  'sticker.manage',
  'chat.moderate',
  'settings.uiDefaults',
  // #558: настройки портала (файловые серверы); админу — миграцией
  // 20261126100000_portal_settings_file_servers.
  'portal.settings.manage',
  'crm.create',
  'crm.manage',
  // #431: управление атрибутами; роли admin выдаётся миграцией 20261028120000_custom_fields.
  'custom_field.manage',
  // #52: ядро проектов; админу — миграцией 20261105000000_projects_core
  // (кроме view_secret — надзор отдельной ролью).
  'project.create',
  'project.manage',
  'project.setup.manage',
  'project.channel.post',
  'project.view_secret',
  // #889: ИИ-агент; миграция 20261127100000_assistant_core выдаёт это право
  // ВСЕМ существующим ролям (решение владельца: все сотрудники сразу).
  'assistant.use',
  // #1097: отсутствия; админу — миграцией 20261203100000_absences (она же даёт
  // «Руководителю» ведение отсутствий подчинённых).
  // #1485: согласование отсутствий (`absence.approve`) выдаётся системной роли «Кадровик» (`hr`)
  // и исключено из дефолта «Администратора» (чтобы админ не тонул в кадровых счётчиках).
  'absence.manage',
  'absence.manage_subordinates',
  'absence.approve',
  // #1201: настройка корпоративного дашборда Главной; админу — миграцией
  // 20261204100000_home_dashboards.
  'home.manage',
  // #1208: модуль «База знаний»; миграцией 20261205100000_kb_module —
  // `kb.space.create` («Администратор», «Руководитель»), `kb.manage_all` («Администратор»).
  'kb.space.create',
  'kb.manage_all',
  // #1466: раздел «Отчёты» и BI-конструктор; админу — миграцией reports.
  'reports.manage_shared',
  'reports.manage_all',
  // #470: управление всеми ресурсами/бронированиями и корпоративными событиями календаря;
  // админу — миграцией 20261228100000_calendar_resources_core.
  'calendar.manage_all',
  'calendar.company_events',
] as const;

/** Не входит в дефолт «Администратора»: системный надзор — отдельная роль,
 *  публикация в канал проекта — руководство/точечная выдача, конфиденциальные
 *  письма — «никто, даже админ» (вердикт владельца 04.11, #461 В3),
 *  операционные очереди кадров и канцелярии — профильные системные роли
 *  «Кадровик» (#1485) и «Канцелярия» (#1757). */
export const ADMIN_EXCLUDED_PERMISSIONS = [
  'project.view_secret',
  'project.channel.post',
  'correspondence.view_confidential',
  // #1485: очередь согласования и кадровые счётчики — роль «Кадровик» (`hr`), не админ.
  'absence.approve',
  // #1757: очередь входящей почты «Новые» и уведомления `letter.arrived` — роль «Канцелярия» (`office`), не админ.
  'correspondence.register',
] as const;

/** Что сид выдаёт роли admin: каталог минус исключения надзора. */
export const GRANTED_ADMIN_PERMISSIONS: readonly string[] = ALL_PERMISSIONS.filter(
  (permission) => !(ADMIN_EXCLUDED_PERMISSIONS as readonly string[]).includes(permission),
);

/** Дополнительные системные роли портала для сида (`moderator`, `office`, `hr`). */
export const EXTRA_SYSTEM_ROLES = [
  {
    code: 'moderator',
    name: 'Модератор портала',
    description: 'Модерация мессенджера: удаление любых сообщений в группах и каналах',
    permissions: ['directory.read', 'chat.moderate'],
  },
  {
    code: 'office',
    name: 'Канцелярия',
    description: 'Регистрация входящих писем, ведение контрагентов',
    permissions: ['correspondence.register', 'crm.create', 'crm.manage'],
  },
  {
    code: 'hr',
    name: 'Кадровик',
    description: 'Согласование и оформление отсутствий, настройка сроков напоминаний по ТК РБ',
    permissions: ['directory.read', 'absence.manage', 'absence.approve'],
  },
] as const;
