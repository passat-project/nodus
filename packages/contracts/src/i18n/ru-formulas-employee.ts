/**
 * UI-строки системных полей профиля сотрудника и ролей пользователей записи
 * для формул (#1808). Вынесено из `ru-formulas.ts` (лимит строк, I5).
 */

/** Подписи системных полей профиля сотрудника (источник «Системное поле»). */
export const employeeSystemFieldStrings = {
  displayName: 'ФИО',
  firstName: 'Имя',
  lastName: 'Фамилия',
  middleName: 'Отчество',
  email: 'Эл. почта',
  mobilePhone: 'Телефон',
  city: 'Город',
  officeLocation: 'Офис / кабинет',
  workdayStart: 'Начало рабочего дня',
  gender: 'Пол',
  status: 'Статус сотрудника',
  departmentName: 'Подразделение (название)',
  position: 'Должность',
  isRemote: 'Удалённая работа',
  workRate: 'Ставка',
  hiredAt: 'Дата найма',
  birthDate: 'Дата рождения',
  department: 'Подразделение',
  manager: 'Руководитель',
  roles: 'Роли',
} as const;

/** Подписи ролей пользователей записи (`record_user`) в источниках формулы. */
export const recordUserRoleStrings = {
  creator: 'Автор',
  assignee: 'Ответственный',
  executor: 'Исполнитель письма',
  resolver: 'Расписавший',
  addressee: 'Адресат письма',
  manager: 'Руководитель проекта',
  createdBy: 'Автор строки',
} as const;
