import type { AssistantAuthType, AssistantHeader } from '@nodus/contracts';

import type { ProviderDraft } from './ai-provider-columns.js';

/** Пара «провайдер + модель» по умолчанию после окна провайдера (#1386: отдельной модели-диспетчера нет). */
export interface ProviderDefaults {
  defaultProviderId: string | null;
  defaultModelId: string | null;
}

/**
 * Окно провайдера управляет парой по умолчанию: тумблер назначает пару на этого
 * провайдера; снятие на текущем — очищает; чужую пару окно не трогает.
 */
export function resolveProviderDefaults(input: {
  editingId: string;
  defaultProviderId: string | null;
  defaultModelId: string | null;
  isDefault: boolean;
  pickedModel: string | null;
}): ProviderDefaults {
  if (input.isDefault) {
    return { defaultProviderId: input.editingId, defaultModelId: input.pickedModel };
  }
  if (input.editingId === input.defaultProviderId) {
    return { defaultProviderId: null, defaultModelId: null };
  }
  return { defaultProviderId: input.defaultProviderId, defaultModelId: input.defaultModelId };
}

/** Собирает очищенный патч провайдера для PUT `/settings/ai`: отбрасывает пустые
 *  строки заголовков и разрешает взаимоисключающие «Заменить» / «Удалить ключ». */
export function buildProviderApplyPatch(input: {
  name: string;
  baseUrl: string;
  authType: AssistantAuthType;
  headers: readonly AssistantHeader[];
  enabled: boolean;
  models: ProviderDraft['models'];
  keyDraft: string;
  clearKey: boolean;
}): Partial<ProviderDraft> {
  const nextKey = input.keyDraft.trim();
  const keyPatch = nextKey
    ? { apiKey: nextKey, clearKey: false }
    : input.clearKey
      ? { clearKey: true, apiKey: undefined, hasKey: false, keyHint: null }
      : {};
  const cleanedHeaders = input.headers
    .filter((header) => header.name.trim() !== '' || header.value.trim() !== '')
    .map((header) => ({ name: header.name.trim(), value: header.value.trim() }));
  return {
    name: input.name.trim(),
    baseUrl: input.baseUrl.trim(),
    authType: input.authType,
    headers: cleanedHeaders,
    enabled: input.enabled,
    models: input.models,
    ...keyPatch,
  };
}
