import { useState } from 'react';
import { Archive, PanelTop, RotateCcw, Type as TypeIcon } from 'lucide-react';
import type { PinnedCardTab, ProjectType } from '@nodus/contracts';
import { projectColorSchema, ui } from '@nodus/contracts';

import { CardDefaultTabsEditor } from '../../../shared/card-tabs/card-default-tabs-editor.js';
import { identityTone } from '../../../shared/ui/identity-tone.js';
import { PanelDanger } from '../../../shared/ui/panel/panel-kit.js';
import { SettingsSplitDialog } from '../../../shared/ui/settings-split-dialog.js';
import { TypeIdentityFields } from '../../../shared/ui/type-identity-fields.js';
import { PROCESS_TYPE_ICON_OPTIONS } from '../../../shared/workflow/process-type-icon-options.js';
import {
  useSetProjectTypeArchived,
  useUpdateProjectType,
} from '../api/project-catalog-mutations.js';

type Section = 'main' | 'tabs';

/**
 * Окно настроек типа проекта (#857, #637): два раздела в каноническом сплите
 * `SettingsSplitDialog` — «Основное» (название, значок, цвет) и «Вкладки по
 * умолчанию» (закреплённые реестры и списки для всех проектов типа).
 * Сохранение немедленное; без права `project.setup.manage` — только чтение.
 */
export function ProjectTypeSettingsDialog({
  type,
  canSetup,
  onClose,
  onArchived,
}: {
  type: ProjectType;
  canSetup: boolean;
  onClose: () => void;
  /** Тип ушёл в архив из этого окна: хост закрывает и окно, и карточку типа. */
  onArchived?: () => void;
}) {
  const update = useUpdateProjectType();
  const archive = useSetProjectTypeArchived();
  const [active, setActive] = useState<Section>('main');
  const archived = type.archivedAt !== null;
  const defaultTabs = type.defaultTabs ?? [];

  const patch = (body: {
    name?: string;
    icon?: ProjectType['icon'];
    color?: ProjectType['color'];
    defaultTabs?: PinnedCardTab[];
  }) => update.mutate({ id: type.id, ...body });

  return (
    <SettingsSplitDialog
      title={`${ui.common.typeSettings.title.project} · ${type.name}`}
      sectionsLabel={ui.common.sections}
      sections={[
        { id: 'main', label: ui.automation.entry.settingsSectionMain, icon: TypeIcon },
        {
          id: 'tabs',
          label: ui.cardSourceTabs.sectionTitle,
          icon: PanelTop,
          ...(defaultTabs.length > 0 ? { badge: defaultTabs.length } : {}),
        },
      ]}
      active={active}
      onActivate={(id) => setActive(id as Section)}
      onClose={onClose}
      danger={
        canSetup ? (
          archived ? (
            <PanelDanger
              icon={RotateCcw}
              onClick={() => archive.mutate({ id: type.id, archived: false })}
            >
              {ui.common.typeSettings.restore}
            </PanelDanger>
          ) : (
            <PanelDanger
              icon={Archive}
              onClick={() =>
                archive.mutate(
                  { id: type.id, archived: true },
                  {
                    onSuccess: () => {
                      onClose();
                      onArchived?.();
                    },
                  },
                )
              }
            >
              {ui.common.typeSettings.archive}
            </PanelDanger>
          )
        ) : undefined
      }
    >
      {active === 'main' ? (
        <TypeIdentityFields
          labels={{
            name: ui.projects.fieldName,
            icon: ui.nodeKinds.panel.icon,
            color: ui.nodeKinds.panel.color,
          }}
          name={{ value: type.name, onChange: (name) => patch({ name }), disabled: !canSetup }}
          icon={{
            value: type.icon,
            options: PROCESS_TYPE_ICON_OPTIONS,
            onChange: (icon) => patch({ icon }),
            disabled: !canSetup,
          }}
          color={{
            value: type.color,
            options: projectColorSchema.options as readonly ProjectType['color'][],
            swatchOf: (color) => identityTone[color].dot,
            nameOf: (color) => ui.structure.colorNames[color],
            onChange: (color) => patch({ color }),
            disabled: !canSetup,
          }}
        />
      ) : null}

      {active === 'tabs' ? (
        <CardDefaultTabsEditor
          hostKind="project"
          tabs={defaultTabs}
          readOnly={!canSetup}
          onChange={(next) => patch({ defaultTabs: next })}
        />
      ) : null}
    </SettingsSplitDialog>
  );
}
