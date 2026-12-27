import { useState } from 'react';
import { typeConfigOf, ui, type ProcessType } from '@nodus/contracts';
import type { LucideIcon } from 'lucide-react';
import {
  Archive,
  Contact,
  FileStack,
  Hash,
  LayoutList,
  Lock,
  MapPin,
  PanelTop,
  Type as TypeIcon,
} from 'lucide-react';

import { useArchiveProcessType, useUpdateProcessTypeConfig } from '../../api/automation-api.js';
import { numberingSummary } from '../../lib/type-settings-summary.js';
import { useCanManageWorkflows } from '../../lib/use-can-manage-workflows.js';
import { CardDefaultTabsEditor } from '../../../../shared/card-tabs/card-default-tabs-editor.js';
import { PanelDanger, PanelField, PanelNote } from '../../../../shared/ui/panel/panel-kit.js';
import { ArchiveWithUsageDialog } from '../../../../shared/ui/scheme-usage-warning.js';
import { SettingsSplitDialog } from '../../../../shared/ui/settings-split-dialog.js';
import { ProcessTypeMainSection } from './process-type-main-section.js';
import { ProcessTypePlacementSection } from './process-type-placement-section.js';
import { ProcessTypeTemplatesSection } from './process-type-templates-section.js';
import { TypeAccessSection } from '../editor/panel/type-settings-access.js';
import { TypeBlocksSection, TypeRoleLabelsSection } from '../editor/panel/type-settings-card.js';

type Section =
  'main' | 'placement' | 'access' | 'card' | 'tabs' | 'roles' | 'templates' | 'numbering';

const SECTIONS: Record<Section, { label: string; icon: LucideIcon }> = {
  main: { label: ui.automation.entry.settingsSectionMain, icon: TypeIcon },
  placement: { label: ui.automation.entry.settingsSectionPlacement, icon: MapPin },
  access: { label: ui.automation.typeSettings.sections.access, icon: Lock },
  card: { label: ui.automation.entry.settingsSectionCard, icon: LayoutList },
  tabs: { label: ui.cardSourceTabs.sectionTitle, icon: PanelTop },
  roles: { label: ui.automation.entry.settingsSectionRoles, icon: Contact },
  templates: { label: ui.automation.templates.section, icon: FileStack },
  numbering: { label: ui.automation.typeSettings.sections.numbering, icon: Hash },
};
const TASK_SECTIONS: readonly Section[] = [
  'main',
  'placement',
  'access',
  'card',
  'tabs',
  'roles',
  'templates',
];
const LETTER_SECTIONS: readonly Section[] = ['main', 'access', 'tabs', 'numbering'];

/**
 * Окно настроек типа процесса (ревизия UI v3, #857; вкладки по умолчанию — #637):
 * слева разделы, справа — содержимое ОДНОГО активного (каркас `SettingsSplitDialog`).
 * У писем системные разделы только для чтения, но «Вкладки по умолчанию»
 * редактируются (не помечая системный тип изменённым).
 */
export function ProcessTypeSettingsDialog({
  type,
  onClose,
  onArchived,
}: {
  type: ProcessType;
  onClose: () => void;
  /** Тип ушёл в архив из этого окна: хост закрывает и окно, и карточку типа. */
  onArchived?: () => void;
}) {
  const canManage = useCanManageWorkflows();
  const archive = useArchiveProcessType(true);
  const updateConfig = useUpdateProcessTypeConfig(type.id);
  const task = type.category === 'task';
  const readOnly = !canManage;
  const locked = !task || readOnly;
  const sections = task ? TASK_SECTIONS : LETTER_SECTIONS;
  const [active, setActive] = useState<Section>('main');
  const [confirmArchive, setConfirmArchive] = useState(false);
  const defaultTabs = typeConfigOf(type).defaultTabs;

  return (
    <>
      <SettingsSplitDialog
        title={`${ui.common.typeSettings.title[task ? 'task' : 'letter']} · ${type.name}`}
        sectionsLabel={ui.common.sections}
        sections={sections.map((id) => ({
          id,
          ...SECTIONS[id],
          ...(id === 'tabs' && defaultTabs.length > 0 ? { badge: defaultTabs.length } : {}),
        }))}
        active={active}
        onActivate={(id) => setActive(id as Section)}
        onClose={onClose}
        danger={
          canManage && !type.isSystem ? (
            <PanelDanger icon={Archive} onClick={() => setConfirmArchive(true)}>
              {ui.common.typeSettings.archive}
            </PanelDanger>
          ) : undefined
        }
      >
        {active === 'main' ? <ProcessTypeMainSection type={type} readOnly={locked} /> : null}
        {active === 'placement' ? (
          <ProcessTypePlacementSection type={type} readOnly={readOnly} />
        ) : null}
        {active === 'access' ? <TypeAccessSection type={type} readOnly={locked} /> : null}
        {active === 'card' ? <TypeBlocksSection type={type} readOnly={locked} /> : null}
        {active === 'tabs' ? (
          <CardDefaultTabsEditor
            hostKind={task ? 'task' : 'letter'}
            tabs={defaultTabs}
            readOnly={readOnly}
            onChange={(next) => updateConfig.mutate({ defaultTabs: next })}
          />
        ) : null}
        {active === 'roles' ? <TypeRoleLabelsSection type={type} readOnly={locked} /> : null}
        {active === 'templates' ? <ProcessTypeTemplatesSection type={type} /> : null}
        {active === 'numbering' ? (
          <div className="flex min-w-0 flex-col gap-4">
            <PanelField label={ui.automation.typeSettings.numbering.format}>
              <p className="font-mono text-sm text-secondary-foreground tabular-nums">
                {numberingSummary(type)}
              </p>
            </PanelField>
            <PanelNote>{ui.automation.typeSettings.numbering.readOnly}</PanelNote>
          </div>
        ) : null}
      </SettingsSplitDialog>
      <ArchiveWithUsageDialog
        open={confirmArchive}
        entityName={type.name}
        usageTarget={task ? { kind: 'process_type', id: type.id } : null}
        pending={archive.isPending}
        onCancel={() => setConfirmArchive(false)}
        onConfirm={() =>
          archive.mutate(type.id, {
            onSuccess: () => {
              setConfirmArchive(false);
              onClose();
              onArchived?.();
            },
          })
        }
      />
    </>
  );
}
