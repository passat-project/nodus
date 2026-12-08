import { useMemo } from 'react';
import type { CustomFieldDefinition, FolderListItem, NodeKind } from '@nodus/contracts';
import {
  ancestorFieldKey,
  indicatorFieldKey,
  listSystemFieldLabel,
  listsStrings,
  ui,
} from '@nodus/contracts';

import { useNodeKinds } from '../api/node-kinds.js';
import { formatDateTime } from '../lib/format.js';
import { monoCell } from '../ui/person-cell.js';
import { attributeColumnFields } from './attribute-fields.js';
import type { DataTableField } from './data-table.js';
import { FolderIndicatorCell } from './folder-indicator-cell.js';
import { useCustomFieldDefinitions } from '../custom-fields/queries.js';

/**
 * Реестр колонок списка папок проекта (#435): системные поля папки (название,
 * вид, шифр, создано) и атрибуты вида папки (module 'node', привязки по
 * nodeKindIds). Одна грамматика плоских списков — «модули не отличаются».
 */
export function makeFolderTableFields({
  definitions,
  kinds,
  allDefinitions,
}: {
  definitions?: readonly CustomFieldDefinition[];
  kinds?: readonly Pick<NodeKind, 'id' | 'name' | 'indicators'>[];
  /** Определения атрибутов задач/реестров для показа `extract: field` в показателях (#557). */
  allDefinitions?: readonly CustomFieldDefinition[];
} = {}): DataTableField<FolderListItem>[] {
  const defById = new Map((allDefinitions ?? definitions ?? []).map((d) => [d.id, d]));
  const indicatorColumns: DataTableField<FolderListItem>[] = [];
  const seenIndicators = new Set<string>();
  for (const kind of kinds ?? []) {
    for (const ind of kind.indicators ?? []) {
      if (seenIndicators.has(ind.id)) continue;
      seenIndicators.add(ind.id);
      const extractFieldDef =
        ind.kind === 'pointer' && ind.source.extract.kind === 'field'
          ? defById.get(ind.source.extract.fieldId)
          : undefined;
      indicatorColumns.push({
        id: indicatorFieldKey(ind.id),
        label: ind.name,
        defaultVisible: true,
        defaultWidth: ind.kind === 'pointer' ? 220 : 130,
        minWidth: 100,
        render: (folder) => (
          <FolderIndicatorCell
            value={folder.indicatorValues?.[ind.id]}
            def={ind}
            fieldDef={extractFieldDef}
          />
        ),
        sortValue: (folder) => {
          const val = folder.indicatorValues?.[ind.id]?.v;
          if (val === null || val === undefined) return null;
          if (typeof val === 'number' || typeof val === 'string') return val;
          return String(val);
        },
      });
    }
  }

  return [
    {
      id: 'name',
      label: listSystemFieldLabel('folder', 'name'),
      defaultVisible: true,
      defaultWidth: 300,
      minWidth: 160,
      maxWidth: 640,
      locked: true,
      render: (folder) => (
        <span className="truncate text-sm font-medium">{folder.displayTitle ?? folder.name}</span>
      ),
      sortValue: (folder) => folder.displayTitle ?? folder.name,
    },
    {
      id: 'kind',
      label: listSystemFieldLabel('folder', 'kind'),
      defaultVisible: true,
      defaultWidth: 170,
      minWidth: 120,
      render: (folder) => {
        const kind = kinds?.find((k) => k.id === folder.kindId);
        return kind ? <span className="text-body-xs">{kind.name}</span> : null;
      },
      sortValue: (folder) => kinds?.find((k) => k.id === folder.kindId)?.name ?? null,
    },
    {
      id: 'code',
      label: ui.structure.columnCode,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 90,
      render: (folder) => (folder.code ? <span className={monoCell}>{folder.code}</span> : null),
      sortValue: (folder) => folder.code,
    },
    {
      id: 'createdAt',
      label: listSystemFieldLabel('folder', 'createdAt'),
      defaultVisible: false,
      defaultWidth: 140,
      minWidth: 112,
      render: (folder) => <span className={monoCell}>{formatDateTime(folder.createdAt)}</span>,
      sortValue: (folder) => folder.createdAt,
    },
    ...indicatorColumns,
    ...(kinds ?? []).map<DataTableField<FolderListItem>>((kind) => ({
      id: ancestorFieldKey(kind.id),
      label: `${listsStrings.panel.ancestorFieldPrefix}${kind.name}`,
      defaultVisible: false,
      defaultWidth: 180,
      minWidth: 120,
      render: (folder) => {
        const anc = folder.ancestors?.[kind.id];
        return anc ? <span className="truncate text-body-xs">{anc.name}</span> : null;
      },
      sortValue: (folder) => folder.ancestors?.[kind.id]?.name ?? null,
    })),
    ...attributeColumnFields<FolderListItem>({ definitions, module: 'node' }),
  ];
}

/** Реестр колонок папок с атрибутами и видами папок (хуки данных). */
export function useFolderTableFields(): DataTableField<FolderListItem>[] {
  const { data: definitions } = useCustomFieldDefinitions('node');
  const { data: taskDefs } = useCustomFieldDefinitions('task');
  const { data: regDefs } = useCustomFieldDefinitions('registry');
  const { data: kinds } = useNodeKinds();
  return useMemo(
    () =>
      makeFolderTableFields({
        definitions: definitions ?? [],
        kinds: kinds ?? [],
        allDefinitions: [...(definitions ?? []), ...(taskDefs ?? []), ...(regDefs ?? [])],
      }),
    [definitions, taskDefs, regDefs, kinds],
  );
}
