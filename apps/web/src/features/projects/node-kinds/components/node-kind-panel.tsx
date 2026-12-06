import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { NodeKind, NodeKindIcon } from '@nodus/contracts';
import { projectColorSchema, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { identityTone } from '../../../../shared/ui/identity-tone.js';
import { CommitInput } from '../../../../shared/ui/panel/commit-field.js';
import { PanelDanger, PanelField, SectionLink } from '../../../../shared/ui/panel/panel-kit.js';
import { SidePanel } from '../../../../shared/ui/panel/side-panel.js';
import { usePresenceValue } from '../../../../shared/ui/panel/drawer-motion.js';
import { useArchiveNodeKind, useUpdateNodeKind } from '../api/node-kinds-api.js';
import type { RenderCreateField } from '../types.js';
import { NodeKindCapabilitiesSection } from './node-kind-capabilities-section.js';
import { NodeKindFormSection } from './node-kind-form-section.js';
import {
  NODE_KIND_ICON_KEYS,
  NodeKindGlyph,
  NodeKindTile,
} from '../../structure/lib/node-kind-icon.js';
import { capabilitiesSummary, formSummary } from './node-kind-summary.js';

type Section = 'root' | 'form' | 'capabilities';

/**
 * Панель вида папки (#556, §4c): корень (название, значок, цвет) →
 * раздел «При создании папки» (шифр и атрибуты: скрыто / по желанию /
 * обязательно) → раздел «Возможности» (три переключателя). Разделы
 * заменяются целиком и сохраняются сразу — как конфигурация типа
 * процесса (#432). Без права `project.setup.manage` — только просмотр.
 */
export function NodeKindPanel({
  kind,
  canSetup,
  canCreateField,
  onClose,
  onBackToType,
  renderCreateField,
}: {
  kind: NodeKind | null;
  canSetup: boolean;
  /** Право `custom_field.manage` — «Создать атрибут…» в форме вида. */
  canCreateField: boolean;
  onClose: () => void;
  /** Вид открыт из «Настроек типа»: «назад» в корне возвращает в «Виды
   *  папок» (страница поверх панели типа, грамматика #432). */
  onBackToType?: () => void;
  renderCreateField?: RenderCreateField;
}) {
  const update = useUpdateNodeKind();
  const archive = useArchiveNodeKind();
  const [section, setSection] = useState<Section>('root');
  const [lastKindId, setLastKindId] = useState<string | null>(kind?.id ?? null);
  const [wasOpen, setWasOpen] = useState(kind !== null);
  const isOpen = kind !== null;
  // Раздел «корень» — только при открытии или смене непустого вида; при
  // закрытии (`kind → null`) раздел удерживается до конца анимации (#1266).
  if (isOpen && (!wasOpen || kind.id !== lastKindId)) {
    setLastKindId(kind.id);
    setSection('root');
  }
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
  }
  // Удерживаем вид папки на время закрытия SidePanel, чтобы панель
  // схлопывалась с содержимым, а не пустой рамкой (#1266).
  const shownKind = usePresenceValue(kind);

  if (!shownKind) {
    return (
      <SidePanel open={false} title={ui.nodeKinds.panel.title} onClose={onClose}>
        {null}
      </SidePanel>
    );
  }

  return (
    <SidePanel
      open={kind !== null}
      // Шапка — ПРЕДМЕТ панели, а не имя вида (как «Настройки типа» у типа
      // процесса, #432): имя живёт полем «Название», капсом оно читалось
      // рубрикой. Плитка вида даёт идентичность с первого взгляда.
      title={
        section === 'root'
          ? ui.nodeKinds.panel.title
          : section === 'form'
            ? ui.nodeKinds.panel.formSection
            : ui.nodeKinds.panel.capabilitiesSection
      }
      leading={<NodeKindTile icon={shownKind.icon} color={shownKind.color} />}
      onClose={onClose}
      onBack={section === 'root' ? onBackToType : () => setSection('root')}
    >
      {section === 'root' ? (
        <KindRoot
          kind={shownKind}
          canSetup={canSetup}
          onName={(name) => update.mutate({ id: shownKind.id, name })}
          onIcon={(icon) => update.mutate({ id: shownKind.id, icon })}
          onColor={(color) => update.mutate({ id: shownKind.id, color })}
          onForm={() => setSection('form')}
          onCapabilities={() => setSection('capabilities')}
          onArchive={() => archive.mutate({ id: shownKind.id, archived: true })}
          onRestore={() => archive.mutate({ id: shownKind.id, archived: false })}
        />
      ) : section === 'form' ? (
        <NodeKindFormSection
          kind={shownKind}
          canSetup={canSetup}
          canCreateField={canCreateField}
          renderCreateField={renderCreateField}
          onSave={(form) => update.mutate({ id: shownKind.id, form })}
        />
      ) : (
        <NodeKindCapabilitiesSection
          kind={shownKind}
          canSetup={canSetup}
          onToggle={(capabilities) => update.mutate({ id: shownKind.id, capabilities })}
        />
      )}
    </SidePanel>
  );
}

function KindRoot({
  kind,
  canSetup,
  onName,
  onIcon,
  onColor,
  onForm,
  onCapabilities,
  onArchive,
  onRestore,
}: {
  kind: NodeKind;
  canSetup: boolean;
  onName: (name: string) => void;
  onIcon: (icon: NodeKindIcon) => void;
  onColor: (color: NodeKind['color']) => void;
  onForm: () => void;
  onCapabilities: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  const archived = kind.archivedAt !== null;
  return (
    <>
      <PanelField label={ui.nodeKinds.panel.name}>
        <CommitInput
          value={kind.name}
          required
          disabled={!canSetup}
          onCommit={onName}
          className="h-8 text-sm"
        />
      </PanelField>

      <PanelField label={ui.nodeKinds.panel.icon}>
        {/* Та же сетка значков, что у настроек типа процесса (#432): восемь
            долей ширины панели, ячейки квадратные — 15 значков встают в два
            ряда без наездов. */}
        <div className="grid grid-cols-8 gap-1">
          {NODE_KIND_ICON_KEYS.map((icon) => (
            <button
              key={icon}
              type="button"
              disabled={!canSetup}
              onClick={() => onIcon(icon)}
              aria-label={ui.structure.iconNames[icon]}
              title={ui.structure.iconNames[icon]}
              aria-pressed={kind.icon === icon}
              className={cn(
                'flex aspect-square min-w-0 items-center justify-center rounded-lg border transition-colors disabled:cursor-default',
                kind.icon === icon
                  ? 'border-ring bg-accent text-foreground'
                  : 'border-border text-muted-foreground enabled:hover:border-input enabled:hover:text-foreground',
              )}
            >
              <NodeKindGlyph icon={icon} className="size-4" />
            </button>
          ))}
        </div>
      </PanelField>

      <PanelField label={ui.nodeKinds.panel.color}>
        {/* Свотчи — круги цвета-идентичности, выбранный обведён тоном
            основного текста (грамматика «Настроек типа», #432). */}
        <div className="flex flex-wrap gap-2">
          {projectColorSchema.options.map((color) => (
            <button
              key={color}
              type="button"
              disabled={!canSetup}
              onClick={() => onColor(color)}
              aria-label={ui.structure.colorNames[color]}
              title={ui.structure.colorNames[color]}
              aria-pressed={kind.color === color}
              className={cn(
                'size-6 rounded-full border-2 transition-colors disabled:cursor-default',
                identityTone[color].dot,
                kind.color === color ? 'border-foreground' : 'border-transparent',
              )}
            />
          ))}
        </div>
      </PanelField>

      <SectionLink
        title={ui.nodeKinds.panel.formSection}
        summary={formSummary(kind)}
        onClick={onForm}
      />
      <SectionLink
        title={ui.nodeKinds.panel.capabilitiesSection}
        summary={capabilitiesSummary(kind)}
        onClick={onCapabilities}
      />

      {canSetup ? (
        archived ? (
          <PanelDanger icon={RotateCcw} onClick={onRestore}>
            {ui.nodeKinds.panel.restore}
          </PanelDanger>
        ) : (
          <PanelDanger onClick={onArchive}>{ui.nodeKinds.panel.archive}</PanelDanger>
        )
      ) : null}
    </>
  );
}
