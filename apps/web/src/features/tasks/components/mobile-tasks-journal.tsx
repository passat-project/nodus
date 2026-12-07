import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAliveProcessTypes } from '../../../shared/api/process-types-api.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { MobileJournalTools } from '../../../shared/views/mobile-journal-tools.js';
import type { FilterPreset, ListToolbarState } from '../../../shared/views/use-list-toolbar.js';

export function MobileTasksJournal({
  toolbar,
  defs,
  presets,
  controlsTarget,
  showControls = true,
}: {
  toolbar: ListToolbarState;
  defs: FilterFieldDef<TaskListItem>[];
  presets: FilterPreset[];
  /** Неподвижный слой поверх `MobileTabPager`, чтобы «Фильтры» не двигались при свайпе (#1283). */
  controlsTarget?: HTMLElement | null;
  /** Показывать ли кнопку «Фильтры» (false для фоновой вкладки в пейджере). */
  showControls?: boolean;
}) {
  const { data: types } = useAliveProcessTypes();
  const mobileDefs = defs.map((def) => {
    if (def.id === 'type')
      return {
        ...def,
        hidden: false,
        options: (types ?? []).map((t) => ({ value: t.id, label: t.name })),
      };
    if (def.id === 'role')
      return {
        ...def,
        options: [
          ...Object.entries(ui.tasks.myRoles).map(([value, label]) => ({ value, label })),
          ...(def.options ?? []).filter((o) => !(o.value in ui.tasks.myRoles)),
        ],
      };
    return def;
  });
  return (
    <MobileJournalTools
      toolbar={toolbar}
      defs={mobileDefs}
      builtinPresets={presets}
      controlsTarget={controlsTarget}
      showControls={showControls}
    />
  );
}
