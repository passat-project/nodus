import {
  isFilterableRefType,
  isMultipleCapableType,
  type CustomFieldDefault,
  type CustomFieldSettings,
  type CustomFieldType,
} from './custom-field.schemas.js';
import { customFieldValueSchemaOf } from './custom-field-values.js';

/** Проблема формы определения: код + поле (тексты — i18n веба/сервера). */
export interface CustomFieldShapeIssue {
  code:
    | 'settings_not_allowed'
    | 'precision_not_allowed'
    | 'currency_required'
    | 'dictionary_required'
    | 'registry_required'
    | 'default_not_allowed'
    | 'default_invalid';
  path: 'settings' | 'defaultValue';
  message: string;
}

/**
 * Форма определения: какие настройки допустимы типу и годится ли умолчание.
 * Одна функция для superRefine тел API и подсказок формы веба (правило
 * «общая грамматика» — как `checkWorkflowDocument`). Вынесена из
 * `custom-field.schemas.ts` (I5); реэкспортируется оттуда.
 */
export function checkDefinitionShape(
  type: CustomFieldType,
  settings: CustomFieldSettings,
  defaultValue: CustomFieldDefault | null,
): CustomFieldShapeIssue[] {
  const issues: CustomFieldShapeIssue[] = [];
  const has = {
    precision: settings.precision !== undefined,
    currency: settings.currencyId !== undefined && settings.currencyId !== null,
    dictionary: settings.dictionaryId !== undefined,
    registry: settings.registryId !== undefined,
    multiple: settings.multiple === true,
    filterTree: settings.filterTree !== undefined && settings.filterTree !== null,
  };

  if (has.precision && type !== 'number') {
    issues.push({
      code: 'precision_not_allowed',
      path: 'settings',
      message: 'precision is only allowed for number fields',
    });
  }
  if (has.currency && type !== 'money') {
    issues.push({
      code: 'settings_not_allowed',
      path: 'settings',
      message: 'currency is only allowed for money fields',
    });
  }
  if (has.dictionary && type !== 'enum') {
    issues.push({
      code: 'settings_not_allowed',
      path: 'settings',
      message: 'dictionary is only allowed for list fields',
    });
  }
  if (has.registry && type !== 'registry_row') {
    issues.push({
      code: 'settings_not_allowed',
      path: 'settings',
      message: 'registry is only allowed for registry_row fields',
    });
  }
  if (has.multiple && !isMultipleCapableType(type)) {
    issues.push({
      code: 'settings_not_allowed',
      path: 'settings',
      message: 'multiple is only allowed for list and reference fields',
    });
  }
  if (has.filterTree && !isFilterableRefType(type)) {
    issues.push({
      code: 'settings_not_allowed',
      path: 'settings',
      message: 'filterTree is only allowed for filterable reference fields',
    });
  }
  if (type === 'money' && !has.currency) {
    issues.push({
      code: 'currency_required',
      path: 'settings',
      message: 'money field requires currency',
    });
  }
  if (type === 'enum' && !has.dictionary) {
    issues.push({
      code: 'dictionary_required',
      path: 'settings',
      message: 'list field requires dictionary',
    });
  }
  if (type === 'registry_row' && !has.registry) {
    issues.push({
      code: 'registry_required',
      path: 'settings',
      message: 'registry_row field requires registryId',
    });
  }

  if (type === 'counter' && defaultValue !== null) {
    issues.push({
      code: 'default_not_allowed',
      path: 'defaultValue',
      message: 'counter field value is assigned by the workflow engine',
    });
  }
  if (defaultValue?.kind === 'author_department' && type !== 'department') {
    issues.push({
      code: 'default_not_allowed',
      path: 'defaultValue',
      message: 'author department default is only allowed for department fields',
    });
  }
  if (defaultValue?.kind === 'static') {
    const parsed = customFieldValueSchemaOf({ type, settings }).safeParse(defaultValue.value);
    if (!parsed.success) {
      issues.push({
        code: 'default_invalid',
        path: 'defaultValue',
        message: 'default value does not match field type',
      });
    }
  }
  return issues;
}
