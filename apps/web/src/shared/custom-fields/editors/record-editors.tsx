import { ArrowLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ui, type FilterGroup, type ProjectListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { useLettersInfinite, letterRows } from '../../api/letters-list.js';
import { projectsAvailable } from '../../api/projects-available.js';
import { useFilteredProjectFolders, useProjectStructure } from '../../api/project-structure.js';
import { useProjectsList } from '../../api/projects-list.js';
import { useTasksSearch } from '../../api/tasks-search.js';
import { useSanitizedFilterTree } from '../filter-tree-sanitize.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';
import { RefPopover } from './ref-popover.js';

/**
 * Редакторы ссылок на записи (#631 Р5, #1748 множественность, #1749 filterTree):
 * задача, письмо, папка.
 */

/** Отфильтровывает список проектов на 1-м шаге `NodeEditor`, если в `filterTree` задано правило `project`. */
function filterProjectsForNodeTree(
  projects: readonly ProjectListItem[],
  filterTree: FilterGroup | null,
): ProjectListItem[] {
  if (!filterTree || filterTree.logic !== 'and') return [...projects];
  const allowedSets: Set<string>[] = [];
  const excluded = new Set<string>();
  for (const item of filterTree.items) {
    if (item.kind !== 'rule' || item.field !== 'project') continue;
    if (item.op === 'eq' && typeof item.value === 'string') {
      allowedSets.push(new Set([item.value]));
    } else if (item.op === 'in' && Array.isArray(item.value)) {
      const ids = item.value.filter((v): v is string => typeof v === 'string');
      allowedSets.push(new Set(ids));
    } else if (item.op === 'ne' && typeof item.value === 'string') {
      excluded.add(item.value);
    } else if (item.op === 'not_in' && Array.isArray(item.value)) {
      for (const v of item.value) if (typeof v === 'string') excluded.add(v);
    }
  }
  return projects.filter((p) => allowedSets.every((set) => set.has(p.id)) && !excluded.has(p.id));
}

/** Задача: серверный поиск по титулу/номеру + `filterTree` определения (#1749). */
export function TaskEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 250);
  const filterTree = useSanitizedFilterTree(props.definition.settings?.filterTree ?? null);
  const { data, isError, refetch } = useTasksSearch(query, { enabled: open, filterTree });
  const options = (data?.items ?? []).map((task) => ({
    id: task.id,
    label: task.title,
    hint: `№ ${task.number}`,
  }));
  return (
    <RefPopover
      props={props}
      kind="task"
      options={options}
      text={text}
      onTextChange={setText}
      open={open}
      onOpenChange={setOpen}
      clientFilter={false}
      isError={isError}
      onRetry={() => void refetch()}
    />
  );
}

/** Письмо: серверный поиск по журналам + `filterTree` определения (#1749). */
export function LetterEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 250);
  const filterTree = useSanitizedFilterTree(props.definition.settings?.filterTree ?? null);
  const { data, isError, refetch } = useLettersInfinite(null, query ? { search: query } : {}, {
    enabled: open,
    ...(filterTree && filterTree.items.length > 0
      ? { ext: { filter: [], sort: [], totals: [], filterTree } }
      : {}),
  });
  const options = letterRows(data).map((letter) => ({
    id: letter.id,
    label: letter.subject ?? ui.letters.noSubject,
    hint: letter.regNumber ?? undefined,
  }));
  return (
    <RefPopover
      props={props}
      kind="letter"
      options={options}
      text={text}
      onTextChange={setText}
      open={open}
      onOpenChange={setOpen}
      clientFilter={false}
      isError={isError}
      onRetry={() => void refetch()}
    />
  );
}

/** Папка: двухшаговый выбор — проект, затем узел его структуры с поддержкой `multiple` (#1748) и `filterTree` (#1749). */
export function NodeEditor(props: EditorProps) {
  const available = projectsAvailable();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const filterTree = useSanitizedFilterTree(props.definition.settings?.filterTree ?? null);
  const hasFilter = Boolean(filterTree && filterTree.items.length > 0);
  const projectsQuery = useProjectsList({ enabled: available && open });
  const structureQuery = useProjectStructure(available && open && !hasFilter ? projectId : null);
  const filteredFoldersQuery = useFilteredProjectFolders(
    available && open && hasFilter ? projectId : null,
    filterTree,
    { enabled: available && open && hasFilter },
  );
  const filteredProjects = useMemo(
    () => filterProjectsForNodeTree(projectsQuery.data?.items ?? [], filterTree),
    [projectsQuery.data?.items, filterTree],
  );
  const options =
    projectId === null
      ? filteredProjects.map((project) => ({
          id: project.id,
          label: project.name,
          hint: project.code ?? undefined,
        }))
      : hasFilter
        ? (filteredFoldersQuery.data?.items ?? []).map((folder) => ({
            id: folder.id,
            label: folder.name,
          }))
        : (structureQuery.data?.nodes ?? []).map((node) => ({ id: node.id, label: node.name }));
  const projectName = (projectsQuery.data?.items ?? []).find(
    (project) => project.id === projectId,
  )?.name;
  const activeQuery =
    projectId === null ? projectsQuery : hasFilter ? filteredFoldersQuery : structureQuery;

  if (!available) {
    return (
      <EditorTrigger variant={props.variant} disabled ariaLabel={props.definition.name}>
        <CustomFieldValueView
          definition={props.definition}
          value={props.value}
          refs={refsById(props.refs)}
          interactive={false}
        />
      </EditorTrigger>
    );
  }
  return (
    <RefPopover
      props={props}
      kind="node"
      options={options}
      text={text}
      onTextChange={setText}
      open={open}
      onOpenChange={setOpen}
      isError={activeQuery.isError}
      onRetry={() => void activeQuery.refetch()}
      onPick={
        projectId === null
          ? (option) => {
              setProjectId(option.id);
              setText('');
            }
          : undefined
      }
      onClosed={() => setProjectId(null)}
      header={
        projectId !== null ? (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-1.5 text-xs"
              onClick={() => setProjectId(null)}
            >
              <ArrowLeft data-icon="inline-start" className="size-[0.8rem]" strokeWidth={1.75} />
              <span className="max-w-56 truncate">{projectName}</span>
            </Button>
          </div>
        ) : undefined
      }
    />
  );
}
