import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import { isCustomFieldValueFilled } from '../custom-fields/custom-field-values.js';
import type { ProcessCategory } from './process-type.schemas.js';
import type { CreationFieldKey, CreationForm } from './creation-form.js';

/**
 * Форма по умолчанию: у задачи — экспресс-форма, у письма (#464) — поля
 * исходящего без задачных блоков и чипов, у проекта (#856) — пустая (форма
 * создания проекта живёт в `ProjectType.form`).
 */
export function defaultCreationForm(category: ProcessCategory): CreationForm {
  if (category === 'project') {
    return { fields: [], chips: [] };
  }
  if (category === 'task') {
    return {
      fields: ['description', 'assignee', 'deadline', 'project'].map((key) => ({
        key: key as CreationFieldKey,
        label: null,
        required: false,
        preset: null,
      })),
      chips: ['checklist', 'planned', 'files'],
    };
  }
  return {
    fields: [
      { key: 'counterparty', label: null, required: true, preset: null },
      { key: 'signer', label: null, required: false, preset: null },
      { key: 'project', label: null, required: false, preset: null },
      { key: 'replyTo', label: null, required: false, preset: null },
      { key: 'mainDocument', label: null, required: false, preset: null },
      { key: 'attachments', label: null, required: false, preset: null },
      { key: 'confidential', label: null, required: false, preset: null },
    ],
    chips: [],
  };
}

/** «Заполнено» ли значение слота — общая грамматика с окном создания. */
export function isCreationValueFilled(key: CreationFieldKey, value: unknown): boolean {
  if (key === 'description') return typeof value === 'string' && value.trim().length > 0;
  if (key === 'coexecutors' || key === 'observers') return Array.isArray(value) && value.length > 0;
  if (customFieldIdOfKey(key) !== null) return isCustomFieldValueFilled(value);
  return value !== null && value !== undefined && value !== '';
}
