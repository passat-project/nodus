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
