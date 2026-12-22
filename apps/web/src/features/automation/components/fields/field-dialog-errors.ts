import { ErrorCode, errorMessages, ui } from '@nodus/contracts';

import { ApiError } from '../../../../shared/api-client.js';

/** Ошибки полей окна атрибута (ключ — секция формы). */
export interface Errors {
  name?: string;
  options?: string;
  form?: string;
}

/**
 * Извлекает `suggestion` из details 409 `CUSTOM_FIELD_NAME_TAKEN`: существующий
 * атрибут (В3), который диалог предлагает открыть вместо создания дубля.
 */
export function suggestionOf(error: unknown): { definitionId: string; name: string } | null {
  if (!(error instanceof ApiError)) return null;
  const suggestion = (error.details as { suggestion?: { definitionId: string; name: string } })
    ?.suggestion;
  return suggestion ?? null;
}

/** Результат разбора ошибки сохранения определения атрибута. */
export interface FieldSaveErrorResult {
  errors: Errors;
  suggestion?: { definitionId: string; name: string } | null;
}

/** Преобразует исключение API при сохранении атрибута в ошибки формы диалога (#631, #1748). */
export function mapFieldSaveError(
  caught: unknown,
  extractSuggestion: (error: unknown) => { definitionId: string; name: string } | null,
): FieldSaveErrorResult {
  const codeOf = caught instanceof ApiError ? caught.code : null;
  if (codeOf === ErrorCode.CUSTOM_FIELD_NAME_TAKEN) {
    return {
      errors: { name: errorMessages[ErrorCode.CUSTOM_FIELD_NAME_TAKEN] },
      suggestion: extractSuggestion(caught),
    };
  }
  if (codeOf === ErrorCode.DICTIONARY_ITEM_NAME_TAKEN) {
    return { errors: { options: errorMessages[ErrorCode.DICTIONARY_ITEM_NAME_TAKEN] } };
  }
  if (codeOf === ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE && caught instanceof ApiError) {
    const count =
      typeof (caught.details as { count?: unknown } | undefined)?.count === 'number'
        ? (caught.details as { count: number }).count
        : null;
    return {
      errors: {
        form:
          count !== null
            ? ui.customFields.dialog.multipleInUse(count)
            : errorMessages[ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE],
      },
    };
  }
  return {
    errors: {
      form:
        codeOf && codeOf in errorMessages
          ? errorMessages[codeOf as ErrorCode]
          : ui.customFields.dialog.saveError,
    },
  };
}
