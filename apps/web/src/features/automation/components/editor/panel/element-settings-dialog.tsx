import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type {
  CustomFieldModule,
  WorkflowDraftAction,
  WorkflowDraftDocument,
  WorkflowDraftTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import type { RouteEditorTypeRef } from '../route-editor.js';

import { SettingsSplitDialog } from '../../../../../shared/ui/settings-split-dialog.js';
import { TransitionWindowBuilder } from '../window-builder/transition-window-builder.js';
import { ElementGeneralSection } from './element-general-section.js';
import {
  SECTION_ICON,
  sectionBadge,
  sectionLabel,
  sectionsOf,
  type SettingsOwner,
  type SettingsSection,
} from './element-settings-sections.js';
import { TransitionPressSection } from './transition-press-section.js';
import { DecidersSection } from './transition-deciders-section.js';
import { RolesSection } from './transition-roles-section.js';
import { StepsSection } from './steps-section.js';
import { ChecksSection, ShowConditionsSection } from './transition-sections.js';
import { WindowSection } from './window-section.js';

export type SettingsTarget =
  | { kind: 'transition'; transition: WorkflowDraftTransition }
  | { kind: 'action'; action: WorkflowDraftAction };

/**
 * Окно настроек кнопки или действия (#1076, вердикт владельца 27.11:
 * «правая панель — навигация, настройка — большое окно по центру»): разделы
 * колонкой слева (грамматика окна настроек типа), справа — раздел целиком,
 * условия и проверки читаются фразой. Правки сразу уходят в черновик
 * маршрута (шаг истории, «Отменить» работает) — поэтому футер «Закрыть»;
 * мимо-клик окно не закрывает. Редактор окна при нажатии открывается ВМЕСТО
 * настроек (два модальных окна друг на друге не стоят) и по закрытию
 * возвращает их на раздел «Окно».
 */
export function ElementSettingsDialog({
  target,
  document: doc,
  type,
  scope,
  readOnly,
  section,
  onSection,
  onClose,
  creating = false,
  onConfirmCreate,
  onDelete,
}: {
  target: SettingsTarget;
  document: WorkflowDraftDocument;
  type: RouteEditorTypeRef;
  scope: CustomFieldModule;
  readOnly: boolean;
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onClose: () => void;
  /** Режим создания нового действия: кнопки «Отмена» и «Создать» в футере. */
  creating?: boolean;
  /** Подтверждение создания нового действия (фиксация в черновике схемы). */
  onConfirmCreate?: () => void;
  /** Удаление существующего действия прямо из футера окна. */
  onDelete?: () => void;
}) {
  const [builderOpen, setBuilderOpen] = useState(false);
  const owner: SettingsOwner = target.kind;
  const element = target.kind === 'transition' ? target.transition : target.action;
  const category = type.category;
  const s = ui.automation.settings;
  const sections = sectionsOf(owner, category);
  const active = sections.includes(section) ? section : sections[0]!;
  const stageName = (id: string | null) => doc.stages.find((stage) => stage.id === id)?.name ?? '';
  const place =
    target.kind === 'transition'
      ? `${target.transition.fromStageId === null ? ui.automation.anyStatus : stageName(target.transition.fromStageId)} → ${stageName(target.transition.toStageId)}`
      : target.action.stageId === null
        ? ui.automation.panel.actionAtAny
        : stageName(target.action.stageId);

  if (builderOpen) {
    return (
      <TransitionWindowBuilder
        open
        transition={element}
        kind={owner}
        scope={scope}
        typeId={type.id}
        category={category}
        readOnly={readOnly}
        onClose={() => setBuilderOpen(false)}
      />
    );
  }

  const common = { scope, typeId: type.id, readOnly, category, kind: owner } as const;
  const dialogTitle = creating
    ? s.titleCreateAction
    : `${owner === 'action' ? s.titleAction : s.titleTransition} «${element.name}»`;
  const dialogSubtitle = creating
    ? `${place} · ${s.subtitleCreateAction}`
    : `${place} · ${readOnly ? s.subtitleReadOnly : s.subtitle}`;
  const footerActions =
    creating && onConfirmCreate ? (
      <>
        <Button type="button" variant="ghost" onClick={onClose}>
          {ui.common.cancel}
        </Button>
        <Button type="button" disabled={!element.name.trim()} onClick={onConfirmCreate}>
          {s.createActionSubmit}
        </Button>
      </>
    ) : undefined;
  const footerDanger =
    !creating && !readOnly && onDelete ? (
      <Button
        type="button"
        variant="ghost"
        className="text-danger hover:bg-danger/10 hover:text-danger"
        onClick={onDelete}
      >
        <Trash2 className="size-4" strokeWidth={1.75} />
        {ui.automation.panel.deleteAction}
      </Button>
    ) : undefined;

  return (
    <SettingsSplitDialog
      size="wide"
      className="nokey"
      title={dialogTitle}
      subtitle={dialogSubtitle}
      sectionsLabel={s.sections}
      sections={sections.map((id) => ({
        id,
        label: sectionLabel(id, owner),
        icon: SECTION_ICON[id],
        badge: sectionBadge(id, element.rules, category),
      }))}
      active={active}
      onActivate={(id) => onSection(id as SettingsSection)}
      danger={footerDanger}
      actions={footerActions}
      onClose={onClose}
    >
      {active === 'general' ? (
        <ElementGeneralSection
          target={target}
          document={doc}
          readOnly={readOnly}
          category={category}
          autoFocusName={creating}
        />
      ) : null}
      {active === 'roles' ? (
        <RolesSection transition={element} readOnly={readOnly} category={category} kind={owner} />
      ) : null}
      {active === 'deciders' ? (
        <DecidersSection transition={element} readOnly={readOnly} kind={owner} />
      ) : null}
      {active === 'press' && target.kind === 'transition' ? (
        <TransitionPressSection
          transition={target.transition}
          readOnly={readOnly}
          category={category}
        />
      ) : null}
      {active === 'conditions' ? <ShowConditionsSection transition={element} {...common} /> : null}
      {active === 'checks' ? <ChecksSection transition={element} {...common} /> : null}
      {active === 'steps' ? (
        <StepsSection
          owner={element}
          kind={owner}
          document={doc}
          category={category}
          typeId={type.id}
          readOnly={readOnly}
        />
      ) : null}
      {active === 'window' ? (
        <WindowSection
          transition={element}
          {...common}
          onOpenBuilder={() => setBuilderOpen(true)}
        />
      ) : null}
    </SettingsSplitDialog>
  );
}
