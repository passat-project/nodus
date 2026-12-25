import { useMemo } from 'react';
import type { CustomFieldDefinition } from '@nodus/contracts';
import {
  ancestorKindIdOfKey,
  DEFAULT_COMPANY_TIMEZONE,
  isoValueToCompanyDay,
  listSystemFieldLabel,
  listsStrings,
} from '@nodus/contracts';

import { useUsersList } from '../../api/users-list.js';
import { useProjectsList } from '../../api/projects-list.js';
import { useTaskStages } from '../../api/task-stages.js';
import { useNodeKinds } from '../../api/node-kinds.js';
import { useAuthStore } from '../../auth-store.js';
import type { FilterOption } from '../list-filters.js';
import { definitionOfField } from './list-field-values.js';

/**
 * Подписи сырых ключей групп (#435): uuid-ключи (стадия, ответственный,
 * проект, вид папки, варианты атрибутов) показываются именами из реестров
 * портала; чего в реестре нет (контрагент письма, редкий вариант) — именами
 * загруженных строк; остальное — сырым ключом (моно, узкий кейс).
 */

export type GroupKeyLabeler = (field: string, key: string | number | null) => string;

export interface GroupLabelSources {
  /** id → имя из загруженных строк (контрагент, ссылка атрибута). */
  rowNames?: ReadonlyMap<string, string>;
  /** Варианты атрибутных полей панели (enum/department/project/users). */
  optionsByField?: ReadonlyMap<string, readonly FilterOption[]>;
}

export function useGroupKeyLabeler(
  entity: 'task' | 'letter' | 'folder' | 'registry_row',
  definitions: readonly CustomFieldDefinition[] | undefined,
  sources: GroupLabelSources = {},
): GroupKeyLabeler {
  // Полный справочник нужен для подписей свёрнутых групп с уволенными сотрудниками (#1873).
  const { data: users } = useUsersList();
  const { data: projects } = useProjectsList();
  const { data: stages } = useTaskStages();
  const { data: kinds } = useNodeKinds();
  // Пояс компании для форматирования ISO-моментов в день компании (#1337).
  const companyTz = useAuthStore(
    (s) => s.user?.companyTimezone?.trim() || DEFAULT_COMPANY_TIMEZONE,
  );
  const { rowNames } = sources;

  return useMemo(() => {
    const names = new Map<string, string>();
    for (const user of users?.items ?? []) names.set(user.id, user.displayName);
    for (const project of projects?.items ?? []) names.set(project.id, project.name);
    for (const stage of stages ?? []) names.set(stage.id, stage.name);
    for (const kind of kinds ?? []) names.set(kind.id, kind.name);
    if (rowNames) for (const [id, name] of rowNames) if (!names.has(id)) names.set(id, name);
    return (field: string, key: string | number | null): string => {
      if (key === null) {
        const ancKindId = ancestorKindIdOfKey(field);
        if (ancKindId !== null) {
          const kindName = kinds?.find((k) => k.id === ancKindId)?.name;
          if (kindName) return listsStrings.panel.groupWithoutKind.replace('{kind}', kindName);
        }
        return '';
      }
      const raw = String(key);
      if (names.has(raw)) return names.get(raw)!;
      const definition = definitions ? definitionOfField(definitions, field) : undefined;
      if (definition) {
        const options = sources.optionsByField?.get(field);
        const option = options?.find((o) => o.value === raw);
        if (option) return option.label;
        // Дата/момент-атрибут: день компании (`YYYY-MM-DD`, #1337) или ISO-момент
        // (фолбэк) → переводим в день по поясу компании без UTC-среза.
        if (
          definition.type === 'date' ||
          definition.type === 'datetime' ||
          raw.match(/^\d{4}-\d{2}-\d{2}/)
        ) {
          return isoValueToCompanyDay(raw, companyTz) ?? raw.slice(0, 10);
        }
        if (definition.type === 'bool')
          return raw === 'true' ? listsStrings.boolLabels.true : listsStrings.boolLabels.false;
        if (definition.type === 'money') return String(key);
        return raw;
      }
      if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
        return isoValueToCompanyDay(raw, companyTz) ?? raw.slice(0, 10);
      }
      // Системное поле с датой (deadline/decidedAt/createdAt/sentAt/regDate) — день компании.
      const label = listSystemFieldLabel(entity, field as never);
      if (
        field === 'deadline' ||
        field === 'decidedAt' ||
        field === 'createdAt' ||
        field === 'sentAt' ||
        field === 'regDate'
      ) {
        return isoValueToCompanyDay(raw, companyTz) ?? (raw.slice(0, 10) || label);
      }
      return raw;
    };
  }, [
    entity,
    users,
    projects,
    stages,
    kinds,
    companyTz,
    definitions,
    rowNames,
    sources.optionsByField,
  ]);
}
