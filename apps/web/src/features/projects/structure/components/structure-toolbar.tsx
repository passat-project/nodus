import { ChevronsDownUp, ChevronsUpDown, FolderPlus, SearchX } from 'lucide-react';
import type { ProjectNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@nodus/ui/components/empty';

import { CardTabToolbar } from '../../../../shared/ui/entity-card/card-tab-toolbar.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { ListToolbar } from '../../../../shared/views/list-toolbar.js';
import type { FilterFieldDef } from '../../../../shared/views/list-filters.js';
import type { ListToolbarState } from '../../../../shared/views/use-list-toolbar.js';
import type { FieldDef } from '../../../../shared/views/use-view-fields.js';
import { ViewSettings } from '../../../../shared/views/view-settings.js';
import { STRUCTURE_VIEW_KEY } from '../lib/structure-fields.js';

/** Строка инструментов структуры — тот же `ListToolbar`, что у «Задач»
 *  (одинаковая высота и калибр кнопок): создание, поиск, свернуть/развернуть
 *  справа, шестерёнка колонок. Панель фильтра несёт группу «Атрибуты» —
 *  атрибуты папок из реестра (#631). Виды папок настраиваются в
 *  «Автоматизации» (#556) — шестерёнки справочника здесь нет.
 *  `fields` — полный реестр вида с атрибутами папок и задач (#632): он
 *  приходит из модели (определения грузятся с сервера), поэтому не константа. */
export function StructureToolbar({
  toolbar,
  defs,
  fields,
  canEdit,
  onCreateNode,
  onExpandAll,
  onCollapseAll,
}: {
  toolbar: ListToolbarState;
  defs: FilterFieldDef<ProjectNode>[];
  fields: FieldDef[];
  canEdit: boolean;
  onCreateNode: () => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}) {
  const isMobile = useIsMobile();
  return (
    <CardTabToolbar>
      <ListToolbar
        className="min-w-0 flex-1 px-0"
        toolbar={toolbar}
        defs={defs}
        left={
          !isMobile && canEdit ? (
            <Button type="button" onClick={onCreateNode}>
              <FolderPlus data-icon="inline-start" />
              {ui.structure.createNode}
            </Button>
          ) : null
        }
        right={
          !isMobile ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title={ui.structure.expandAll}
                aria-label={ui.structure.expandAll}
                onClick={onExpandAll}
              >
                <ChevronsUpDown className="size-3.5" strokeWidth={1.75} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title={ui.structure.collapseAll}
                aria-label={ui.structure.collapseAll}
                onClick={onCollapseAll}
              >
                <ChevronsDownUp className="size-3.5" strokeWidth={1.75} />
              </Button>
              <ViewSettings viewKey={STRUCTURE_VIEW_KEY} defs={fields} />
            </>
          ) : null
        }
      />
    </CardTabToolbar>
  );
}

/** Пустое состояние структуры: при праве правки на десктопе кнопка «Создать папку» по центру,
 *  на мобильном создание идёт через единый FAB `+` под правым пальцем (#1283). */
export function StructureEmpty({
  canEdit = true,
  onCreateNode,
}: {
  canEdit?: boolean;
  onCreateNode: () => void;
}) {
  const isMobile = useIsMobile();
  return (
    <Empty className="min-h-96 border-0">
      <EmptyMedia variant="icon">
        <FolderPlus className="size-4" />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{ui.structure.empty}</EmptyTitle>
        {canEdit ? <EmptyDescription>{ui.structure.emptyHint}</EmptyDescription> : null}
      </EmptyHeader>
      {canEdit && !isMobile ? (
        <EmptyContent>
          <Button type="button" onClick={onCreateNode}>
            <FolderPlus data-icon="inline-start" />
            {ui.structure.createNode}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/** Пустой результат поиска по структуре. */
export function StructureSearchEmpty({ onReset }: { onReset: () => void }) {
  return (
    <Empty className="min-h-72 border-0">
      <EmptyMedia variant="icon">
        <SearchX className="size-4" />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{ui.structure.searchEmpty}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="ghost" onClick={onReset}>
          {ui.structure.searchReset}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
