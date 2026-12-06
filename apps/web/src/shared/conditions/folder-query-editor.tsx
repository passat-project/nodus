import { useMemo } from 'react';
import {
  ui,
  type ConditionQuantifier,
  type ConditionQuery,
  type ConditionSubject,
  type ConditionSubjectKind,
  type CustomFieldDefinition,
  type NodeKind,
  type ProcessType,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { PhraseRow } from './condition-phrase.js';
import { PredicateListEditor, type PredicateTargetModule } from './predicate-list-editor.js';

/** Субъекты выборки, осмысленные в контексте папки проекта (#865). */
const FOLDER_SUBJECTS: readonly ConditionSubjectKind[] = [
  'self',
  'folder_tasks',
  'project_tasks',
  'project_folders',
  'folder_type_tasks',
  'project',
  'registry_rows',
];

const QUANTIFIERS: readonly ConditionQuantifier[] = ['any', 'all', 'none'];
const ANY_FOLDER_KIND = '__any__';

/** Определить тип записей выборки (какие атрибуты и предикаты доступны). */
function targetModuleOf(subject: ConditionSubject): PredicateTargetModule {
  switch (subject.kind) {
    case 'self':
    case 'project_folders':
      return 'node';
    case 'project':
      return 'project';
    case 'registry_rows':
      return 'registry';
    default:
      return 'task';
  }
}

/**
 * Конструктор общей выборки `ConditionQuery` в контексте действия папки (#865):
 * «Какие записи [субъект + параметры] → Где [предикаты И] → Сколько [квантор]».
 */
export function FolderQueryRows({
  query,
  nodeKinds,
  taskTypes,
  registries,
  readOnly,
  onChange,
}: {
  query: ConditionQuery;
  nodeKinds: readonly NodeKind[];
  taskTypes: readonly ProcessType[];
  registries: readonly { id: string; name: string }[];
  readOnly: boolean;
  onChange: (next: ConditionQuery) => void;
}) {
  const t = ui.automation.condition;
  const s = ui.automation.settings;
  const targetModule = targetModuleOf(query.subject);
  const { data: moduleDefs = [] } = useCustomFieldDefinitions(targetModule);

  const definitions = useMemo<readonly CustomFieldDefinition[]>(() => {
    if (query.subject.kind !== 'registry_rows') return moduleDefs;
    const regId = query.subject.registryId;
    return regId ? moduleDefs.filter((d) => d.bindings.registryIds.includes(regId)) : [];
  }, [moduleDefs, query.subject]);

  /** Сменить субъект выборки, сбрасывая несовместимые предикаты `where`. */
  function changeSubject(kind: ConditionSubjectKind) {
    if (kind === query.subject.kind) return;
    let subject: ConditionSubject;
    switch (kind) {
      case 'project_folders':
        subject = { kind };
        break;
      case 'folder_type_tasks':
        subject = { kind, folderTypeId: nodeKinds[0]?.id ?? '' };
        break;
      case 'registry_rows':
        subject = { kind, registryId: registries[0]?.id ?? '', scope: 'folder' };
        break;
      default:
        subject = { kind } as ConditionSubject;
        break;
    }
    onChange({ ...query, subject, where: [] });
  }

  return (
    <>
      <PhraseRow label={s.rowSubject}>
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
          <Select
            value={query.subject.kind}
            disabled={readOnly}
            onValueChange={(v) => changeSubject(v as ConditionSubjectKind)}
          >
            <SelectTrigger className="h-8 w-56 min-w-0 text-sm" aria-label={s.rowSubject}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {FOLDER_SUBJECTS.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {kind === 'folder_tasks' ? ui.nodeKinds.indicators.sourceTasks : t.subjects[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {query.subject.kind === 'project_folders' ? (
            <Select
              value={query.subject.folderTypeId ?? ANY_FOLDER_KIND}
              disabled={readOnly}
              onValueChange={(v) =>
                onChange({
                  ...query,
                  subject: {
                    kind: 'project_folders',
                    ...(v === ANY_FOLDER_KIND ? {} : { folderTypeId: v }),
                  },
                })
              }
            >
              <SelectTrigger className="h-8 w-52 min-w-0 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={ANY_FOLDER_KIND}>{t.subjectFolderTypeAny}</SelectItem>
                {nodeKinds.map((kind) => (
                  <SelectItem key={kind.id} value={kind.id}>
                    {kind.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          {query.subject.kind === 'folder_type_tasks' ? (
            <Select
              value={query.subject.folderTypeId || undefined}
              disabled={readOnly}
              onValueChange={(folderTypeId) =>
                onChange({ ...query, subject: { kind: 'folder_type_tasks', folderTypeId } })
              }
            >
              <SelectTrigger className="h-8 w-52 min-w-0 text-sm">
                <SelectValue placeholder={t.subjectFolderType} />
              </SelectTrigger>
              <SelectContent position="popper">
                {nodeKinds.map((kind) => (
                  <SelectItem key={kind.id} value={kind.id}>
                    {kind.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          {query.subject.kind === 'registry_rows' ? (
            <>
              <Select
                value={query.subject.registryId || undefined}
                disabled={readOnly}
                onValueChange={(registryId) => {
                  if (query.subject.kind !== 'registry_rows') return;
                  onChange({
                    ...query,
                    subject: { kind: 'registry_rows', registryId, scope: query.subject.scope },
                    where: [],
                  });
                }}
              >
                <SelectTrigger className="h-8 w-52 min-w-0 text-sm">
                  <SelectValue placeholder={ui.nodeKinds.indicators.registryPlaceholder} />
                </SelectTrigger>
                <SelectContent position="popper">
                  {registries.map((reg) => (
                    <SelectItem key={reg.id} value={reg.id}>
                      {reg.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={query.subject.scope}
                disabled={readOnly}
                onValueChange={(scope) => {
                  if (query.subject.kind !== 'registry_rows') return;
                  onChange({
                    ...query,
                    subject: {
                      kind: 'registry_rows',
                      registryId: query.subject.registryId,
                      scope: scope as 'folder' | 'project' | 'all',
                    },
                  });
                }}
              >
                <SelectTrigger
                  className="h-8 w-44 min-w-0 text-sm"
                  aria-label={ui.registries.steps.scopeLabel}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="folder">{ui.registries.steps.scopeFolder}</SelectItem>
                  <SelectItem value="project">{ui.registries.steps.scopeProject}</SelectItem>
                  <SelectItem value="all">{ui.registries.steps.scopeAll}</SelectItem>
                </SelectContent>
              </Select>
            </>
          ) : null}
        </div>
      </PhraseRow>

      <PhraseRow label={s.rowWhere}>
        <PredicateListEditor
          predicates={query.where}
          targetModule={targetModule}
          definitions={definitions}
          taskTypes={taskTypes}
          readOnly={readOnly}
          onChange={(where) => onChange({ ...query, where })}
        />
      </PhraseRow>

      <PhraseRow label={s.rowQuantifier}>
        <Select
          value={query.quantifier}
          disabled={readOnly}
          onValueChange={(quantifier) =>
            onChange({ ...query, quantifier: quantifier as ConditionQuantifier })
          }
        >
          <SelectTrigger className="h-8 w-52 min-w-0 text-sm" aria-label={s.rowQuantifier}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {QUANTIFIERS.map((q) => (
              <SelectItem key={q} value={q}>
                {t.quantifiers[q]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PhraseRow>
    </>
  );
}
