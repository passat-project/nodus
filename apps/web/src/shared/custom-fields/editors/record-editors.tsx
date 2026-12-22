import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { useDebouncedValue } from '../../lib/use-debounced-value.js';
import { useLettersInfinite, letterRows } from '../../api/letters-list.js';
import { projectsAvailable } from '../../api/projects-available.js';
import { useProjectStructure } from '../../api/project-structure.js';
import { useProjectsList } from '../../api/projects-list.js';
import { useTasksSearch } from '../../api/tasks-search.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';
import { RefPopover } from './ref-popover.js';

/**
 * Редакторы ссылок на записи (#631 Р5, #1748 множественность, #1749 filterTree):
 * задача, письмо, папка.
 */

/** Задача: серверный поиск по титулу/номеру + `filterTree` определения (#1749). */
export function TaskEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 250);
  const filterTree = props.definition.settings?.filterTree ?? null;
  const { data } = useTasksSearch(query, { enabled: open, filterTree });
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
    />
  );
}

/** Письмо: серверный поиск по журналам + `filterTree` определения (#1749). */
export function LetterEditor(props: EditorProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const query = useDebouncedValue(text.trim(), 250);
  const filterTree = props.definition.settings?.filterTree ?? null;
  const { data } = useLettersInfinite(null, query ? { search: query } : {}, {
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
    />
  );
}

/** Папка: двухшаговый выбор — проект, затем узел его структуры (поддерживает multiple, #1748). */
export function NodeEditor(props: EditorProps) {
  const available = projectsAvailable();
  const [text, setText] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const { data: projects } = useProjectsList({ enabled: available });
  const { data: structure } = useProjectStructure(available ? projectId : null);
  const options =
    projectId === null
      ? (projects?.items ?? []).map((project) => ({
          id: project.id,
          label: project.name,
          hint: project.code ?? undefined,
        }))
      : (structure?.nodes ?? []).map((node) => ({ id: node.id, label: node.name }));
  const projectName = (projects?.items ?? []).find((project) => project.id === projectId)?.name;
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
