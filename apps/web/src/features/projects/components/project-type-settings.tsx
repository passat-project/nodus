import { Archive, RotateCcw } from 'lucide-react';
import type { NodeKind, ProjectType, ProjectTypeUpdateBody } from '@nodus/contracts';
import { processTypeIconSchema, projectColorSchema, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { identityTone } from '../../../shared/ui/identity-tone.js';
import { CommitInput } from '../../../shared/ui/panel/commit-field.js';
import { PanelDanger, PanelField, SectionLink } from '../../../shared/ui/panel/panel-kit.js';
import { SidePanel } from '../../../shared/ui/panel/side-panel.js';
import { usePresenceValue } from '../../../shared/ui/panel/drawer-motion.js';
import { ProcessTypeGlyph } from '../../../shared/workflow/process-type-icon.js';
import {
  useSetProjectTypeArchived,
  useUpdateProjectType,
} from '../api/project-catalog-mutations.js';
import { kindsSummary } from '../lib/project-type-summary.js';
import { ProjectTypeKindsSection } from './project-type-kinds.js';

/** Разделы панели типа: корень и страницы поверх него (как «Настройки
 *  типа» в «Процессах» — раздел заменяет содержимое, «назад» в шапке). */
export type ProjectTypeSection = 'root' | 'kinds';

/**
 * Настройки типа проекта (#556) — правая панель окна-сплита и та же
 * анатомия, что у настроек типа процесса (#432): в корне — поля самого типа
 * (название, значок, цвет) и строка «Виды папок» со сводкой. Окна создания
 * проекта здесь НЕТ: оно открывается с узла «Создание проекта» на канвасе,
 * как «создание» в «Процессах» (вердикт владельца 08.11.2026); атрибуты
 * привязываются к типу в справочнике «Атрибуты». Всё сохраняется сразу
 * (оптимистично); архив — внизу, это не удаление.
 */
export function ProjectTypeSettingsPanel({
  type,
  kinds,
  open,
  section,
  canSetup,
  onSection,
  onClose,
  onOpenKind,
}: {
  type: ProjectType | null;
  kinds: NodeKind[];
  open: boolean;
  section: ProjectTypeSection;
  /** Право `project.setup.manage` — правка; иначе только просмотр. */
  canSetup: boolean;
  onSection: (section: ProjectTypeSection) => void;
  onClose: () => void;
  onOpenKind: (id: string) => void;
}) {
  // Удерживаем тип проекта и активный раздел на время закрытия SidePanel,
  // чтобы панель схлопывалась с тем же экраном, а не прыгала в корень (#1266).
  const shownType = usePresenceValue(open ? type : null);
  const shownSection = usePresenceValue(open ? section : null) ?? 'root';
  if (!shownType) {
    return (
      <SidePanel open={false} title={ui.projects.schemasTypeSettings} onClose={onClose}>
        {null}
      </SidePanel>
    );
  }

  return (
    <SidePanel
      open={open && type !== null}
      title={shownSection === 'root' ? ui.projects.schemasTypeSettings : ui.projects.schemasKinds}
      leading={
        <span
          aria-hidden
          className={cn(
            'flex size-6 items-center justify-center rounded border',
            identityTone[shownType.color].tile,
          )}
        >
          <ProcessTypeGlyph icon={shownType.icon} className="size-3.5" />
        </span>
      }
      onClose={onClose}
      onBack={shownSection === 'root' ? undefined : () => onSection('root')}
    >
      {shownSection === 'root' ? (
        <TypeRoot type={shownType} kinds={kinds} canSetup={canSetup} onSection={onSection} />
      ) : (
        <ProjectTypeKindsSection
          type={shownType}
          kinds={kinds}
          canSetup={canSetup}
          onOpenKind={onOpenKind}
        />
      )}
    </SidePanel>
  );
}

/** Корень панели: поля элемента, затем разделы строками «›» со сводкой —
 *  «колбасы» до низа нет (вердикт владельца 26.10.2026, #432). */
function TypeRoot({
  type,
  kinds,
  canSetup,
  onSection,
}: {
  type: ProjectType;
  kinds: NodeKind[];
  canSetup: boolean;
  onSection: (section: ProjectTypeSection) => void;
}) {
  const update = useUpdateProjectType();
  const archive = useSetProjectTypeArchived();
  const archived = type.archivedAt !== null;
  const patch = (body: { id: string } & ProjectTypeUpdateBody) => update.mutate(body);

  return (
    <>
      <PanelField label={ui.projects.fieldName}>
        <CommitInput
          value={type.name}
          required
          disabled={!canSetup}
          onCommit={(name) => patch({ id: type.id, name })}
          className="h-8 text-sm"
        />
      </PanelField>

      <PanelField label={ui.nodeKinds.panel.icon}>
        <div className="grid grid-cols-8 gap-1">
          {processTypeIconSchema.options.map((icon) => (
            <button
              key={icon}
              type="button"
              disabled={!canSetup}
              onClick={() => patch({ id: type.id, icon })}
              aria-pressed={type.icon === icon}
              aria-label={icon}
              className={cn(
                'flex aspect-square min-w-0 items-center justify-center rounded-lg border transition-colors disabled:cursor-default',
                type.icon === icon
                  ? 'border-ring bg-accent text-foreground'
                  : 'border-border text-muted-foreground enabled:hover:border-input enabled:hover:text-foreground',
              )}
            >
              <ProcessTypeGlyph icon={icon} className="size-4" />
            </button>
          ))}
        </div>
      </PanelField>

      <PanelField label={ui.nodeKinds.panel.color}>
        <div className="flex flex-wrap gap-2">
          {projectColorSchema.options.map((color) => (
            <button
              key={color}
              type="button"
              disabled={!canSetup}
              onClick={() => patch({ id: type.id, color })}
              aria-label={ui.structure.colorNames[color]}
              title={ui.structure.colorNames[color]}
              aria-pressed={type.color === color}
              className={cn(
                'size-6 rounded-full border-2 transition-colors disabled:cursor-default',
                identityTone[color].dot,
                type.color === color ? 'border-foreground' : 'border-transparent',
              )}
            />
          ))}
        </div>
      </PanelField>

      <div className="flex min-w-0 flex-col">
        <SectionLink
          title={ui.projects.schemasKinds}
          summary={kindsSummary(type, kinds)}
          onClick={() => onSection('kinds')}
        />
      </div>

      {canSetup ? (
        archived ? (
          <PanelDanger
            icon={RotateCcw}
            onClick={() => archive.mutate({ id: type.id, archived: false })}
          >
            {ui.projects.typesRestore}
          </PanelDanger>
        ) : (
          <PanelDanger
            icon={Archive}
            onClick={() => archive.mutate({ id: type.id, archived: true })}
          >
            {ui.projects.typesArchive}
          </PanelDanger>
        )
      ) : null}
    </>
  );
}
