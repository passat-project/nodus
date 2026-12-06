/**
 * Причины отсутствия глобального `@RequirePermission` на маршрутах реестров (#636):
 * доступ уровня каждого реестра (`view`/`create`/`edit`/`delete`) и видимость
 * контекстных записей (секретных проектов/задач) проверяет `RegistryAccessService`.
 */
export const REGISTRIES_WITHOUT_PERMISSION: Record<string, string> = {
  'GET /registries/access-summary':
    'сводка видимости вкладки «Реестры» для текущего пользователя (#636)',
  'GET /registries':
    'фильтр видимости реестров по правам каждого реестра в RegistriesService (#636)',
  'GET /registries/:id':
    'проверка права view конкретного реестра в RegistriesService (404 без оракула, #636)',
  'GET /registries/:registryId/rows/lookup':
    'проверка права view реестра и видимости контекста строк в RegistryRowsService (#636)',
  'GET /registries/:registryId/rows':
    'проверка права view реестра, рамки и видимости контекста строк в RegistryRowsService (#636)',
  'GET /registries/:registryId/rows/:rowId':
    'проверка права view реестра и видимости контекста строки (404 без оракула, #636)',
  'POST /registries/:registryId/rows':
    'проверка права create конкретного реестра в RegistryRowsService (#636)',
  'PATCH /registries/:registryId/rows/:rowId':
    'проверка права edit конкретного реестра в RegistryRowsService (#636)',
  'DELETE /registries/:registryId/rows/:rowId':
    'проверка права delete конкретного реестра в RegistryRowsService (#636)',
  'POST /registries/:registryId/rows/:rowId/annul':
    'проверка права annul конкретного реестра в RegistryRowsService (#557)',
};
