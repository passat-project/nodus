import type {
  FormulaEntity,
  FormulaHostKind,
  FormulaValueType,
  RecordUserRole,
} from './formula.js';

/**
 * Справочник полей сотрудника и допустимых ролей `record_user` для каталога
 * языка формул (#1808 Р1/Р2). Вынесено из `formula-catalog.ts` (лимит строк, I5).
 */

/** Спецификация системного поля, доступного формулам (`entity:key`). */
export interface FormulaSystemFieldSpec {
  entity: FormulaEntity;
  key: string;
  type: FormulaValueType;
}

/** Допустимые роли `record_user` для каждого носителя формулы (#1808 Р2). */
export const FORMULA_RECORD_USER_ROLES: Readonly<
  Record<FormulaHostKind, readonly RecordUserRole[]>
> = {
  task: ['creator', 'assignee'],
  letter: ['executor', 'resolver', 'addressee'],
  project: ['manager'],
  registry_row: ['createdBy'],
  node: [],
};

/** Системные поля профиля сотрудника (#1808 Р1, 20 полей). */
export const FORMULA_EMPLOYEE_SYSTEM_FIELDS: readonly FormulaSystemFieldSpec[] = [
  { entity: 'employee', key: 'displayName', type: 'string' },
  { entity: 'employee', key: 'firstName', type: 'string' },
  { entity: 'employee', key: 'lastName', type: 'string' },
  { entity: 'employee', key: 'middleName', type: 'string' },
  { entity: 'employee', key: 'email', type: 'string' },
  { entity: 'employee', key: 'mobilePhone', type: 'string' },
  { entity: 'employee', key: 'city', type: 'string' },
  { entity: 'employee', key: 'officeLocation', type: 'string' },
  { entity: 'employee', key: 'workdayStart', type: 'string' },
  { entity: 'employee', key: 'gender', type: 'string' },
  { entity: 'employee', key: 'status', type: 'string' },
  { entity: 'employee', key: 'departmentName', type: 'string' },
  { entity: 'employee', key: 'position', type: 'string' },
  { entity: 'employee', key: 'isRemote', type: 'boolean' },
  { entity: 'employee', key: 'workRate', type: 'number' },
  { entity: 'employee', key: 'hiredAt', type: 'date' },
  { entity: 'employee', key: 'birthDate', type: 'date' },
  { entity: 'employee', key: 'department', type: 'ref' },
  { entity: 'employee', key: 'manager', type: 'ref' },
  { entity: 'employee', key: 'roles', type: 'list' },
];
