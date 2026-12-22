import { isEmployeeOnlyCard, type CustomFieldDefinition } from '@nodus/contracts';

import type { RegistryScoping, RegistryTarget } from './custom-field-registry.port.js';

/**
 * Хелперы отбора определений по месту привязки (`RegistryTarget`) для
 * `CustomFieldRegistryProvider`.
 */

/** Привязано ли определение к месту (Р3): строка `field_bindings`. */
export function boundTo(target: RegistryTarget): (definition: CustomFieldDefinition) => boolean {
  return (definition) => {
    switch (target.kind) {
      case 'process_type':
        return definition.bindings.processTypeIds.includes(target.id);
      case 'project_type':
        return definition.bindings.projectTypeIds.includes(target.id);
      case 'node_kind':
        return definition.bindings.nodeKindIds.includes(target.id);
      case 'registry_kind':
        return definition.bindings.registryIds.includes(target.id);
      case 'resource_type':
        return definition.bindings.resourceTypeIds.includes(target.id);
      case 'employee':
        return definition.bindings.employeeCard;
    }
  };
}

/**
 * Определения для проверки значений выбранного места; без места — записи без
 * employee-only (#814, C24): target-less вызов не открывает атрибуты только
 * карточки сотрудника.
 */
export function valueDefinitions(
  definitions: readonly CustomFieldDefinition[],
  scoping: RegistryScoping,
): CustomFieldDefinition[] {
  if (scoping.target === undefined) {
    return definitions.filter((definition) => !isEmployeeOnlyCard(definition));
  }
  return definitions.filter(boundTo(scoping.target));
}
