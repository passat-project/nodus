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
}: {
  toolbar: ListToolbarState;
  defs: FilterFieldDef<TaskListItem>[];
  presets: FilterPreset[];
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
  return <MobileJournalTools toolbar={toolbar} defs={mobileDefs} builtinPresets={presets} />;
}
