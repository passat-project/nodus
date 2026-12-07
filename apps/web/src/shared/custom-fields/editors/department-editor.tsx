import { useMemo, useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useDepartmentsList } from '../../api/departments-list.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';

/**
 * Подразделение (управленческое дерево): выбор по id, показ — имя из ссылок
 * детали (или из загруженного дерева подразделений, когда значение пришло из
 * предзаполнения `author_department` / пресета без ссылки в `props.refs`, #437).
 * Уровень вложенности — отступом, архивные/неактивные приглушены
 * (старое значение читается, новое выбирается только активным).
 */
export function DepartmentEditor(props: EditorProps) {
  const departments = useDepartmentsList();
  const [open, setOpen] = useState(false);

  /** Карта ссылок с добором названия подразделения из справочника при предзаполнении. */
  const resolvedRefs = useMemo(() => {
    const map = new Map(refsById(props.refs));
    if (typeof props.value === 'string' && !map.has(props.value)) {
      const matched = departments.find((department) => department.id === props.value);
      if (matched) {
        map.set(matched.id, {
          kind: 'department',
          id: matched.id,
          name: matched.name,
          avatarUrl: null,
          archived: !matched.isActive,
        });
      }
    }
    return map;
  }, [props.refs, props.value, departments]);

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={setOpen}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      isEmpty={departments.length === 0}
      emptyText={ui.common.empty}
      trigger={
        <EditorTrigger
          variant={props.variant}
          disabled={props.disabled}
          ariaLabel={props.definition.name}
          open={open}
        >
          <CustomFieldValueView
            definition={props.definition}
            value={props.value}
            refs={resolvedRefs}
          />
        </EditorTrigger>
      }
    >
      {departments.map((department) => {
        const on = props.value === department.id;
        return (
          <EntityPickerOption
            key={department.id}
            selected={on}
            disabled={!department.isActive}
            onSelect={() => {
              props.onCommit(department.id, [
                {
                  kind: 'department',
                  id: department.id,
                  name: department.name,
                  avatarUrl: null,
                  archived: false,
                },
              ]);
              setOpen(false);
            }}
            style={{ paddingLeft: 8 + department.depth * 14 }}
            className={cn(!department.isActive && 'opacity-50')}
          >
            <span className="min-w-0 flex-1 truncate">{department.name}</span>
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
