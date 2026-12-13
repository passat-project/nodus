import {
  CARD_TAB_LIMITS,
  cardTabRelationKindSchema,
  ui,
  type CardTabHostKind,
  type CardTabRelationKind,
  type CardTabScope,
  type CardTabSource,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { isScopeAvailableInContext, type CardTabHostContext } from './card-tabs-model.js';
import { useCardTabDraft } from './use-card-tab-draft.js';

export { suggestTabTitle, useCardTabDraft } from './use-card-tab-draft.js';

/** Общие поля выбора источника, цели, рамки и названия вкладки для редактора типа и поповера «+». */
export function CardTabSourceFields({
  hostKind,
  hostContext,
  draft,
  columns = 1,
}: {
  hostKind: CardTabHostKind;
  hostContext?: CardTabHostContext;
  draft: ReturnType<typeof useCardTabDraft>;
  columns?: 1 | 2;
}) {
  const missingProject =
    hostContext !== undefined &&
    draft.validScopes.includes('project') &&
    !isScopeAvailableInContext('project', hostContext);
  const missingFolder =
    hostContext !== undefined &&
    draft.validScopes.includes('folder') &&
    !isScopeAvailableInContext('folder', hostContext);

  const gridClass = columns === 2 ? 'grid grid-cols-1 gap-3 sm:grid-cols-2' : 'flex flex-col gap-3';

  return (
    <div className={cn(gridClass, 'min-w-0')}>
      {draft.sources.length > 1 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.cardSourceTabs.sourceLabel}
          </label>
          <Select
            value={draft.sourceKind}
            onValueChange={(value) => draft.setSourceKind(value as CardTabSource['kind'])}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {draft.sources.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {ui.cardSourceTabs.sources[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {draft.sourceKind === 'registry' ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.cardSourceTabs.registryLabel}
          </label>
          <Select
            value={draft.effectiveRegistryId}
            onValueChange={draft.setRegistryId}
            disabled={draft.activeRegistries.length === 0}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue
                placeholder={
                  draft.activeRegistries.length === 0
                    ? ui.cardSourceTabs.noRegistries
                    : ui.cardSourceTabs.registryPlaceholder
                }
              />
            </SelectTrigger>
            <SelectContent>
              {draft.activeRegistries.map((reg) => (
                <SelectItem key={reg.id} value={reg.id}>
                  {reg.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {draft.sourceKind === 'saved_view' ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.cardSourceTabs.savedViewLabel}
          </label>
          <Select
            value={draft.effectiveViewId}
            onValueChange={draft.setViewId}
            disabled={draft.savedViews.length === 0}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue
                placeholder={
                  draft.savedViews.length === 0
                    ? ui.cardSourceTabs.noSavedViews
                    : ui.cardSourceTabs.savedViewPlaceholder
                }
              />
            </SelectTrigger>
            <SelectContent>
              {draft.savedViews.map((view) => (
                <SelectItem key={view.id} value={view.id}>
                  {view.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {draft.sourceKind === 'report' ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.cardSourceTabs.reportLabel}
          </label>
          <Select
            value={draft.effectiveReportId}
            onValueChange={draft.setReportId}
            disabled={draft.reports.length === 0}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue
                placeholder={
                  draft.reports.length === 0
                    ? ui.cardSourceTabs.noReports
                    : ui.cardSourceTabs.reportPlaceholder
                }
              />
            </SelectTrigger>
            <SelectContent>
              {draft.reports.map((rep) => (
                <SelectItem key={rep.id} value={rep.id}>
                  {rep.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {draft.sourceKind === 'related_chat' ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.cardSourceTabs.relationKindLabel}
          </label>
          <Select
            value={draft.relationKind}
            onValueChange={(value) => draft.setRelationKind(value as CardTabRelationKind)}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {cardTabRelationKindSchema.options.map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {ui.cardSourceTabs.relationKinds[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {draft.needsScope ? (
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">
            {ui.cardSourceTabs.scopeLabel}
          </label>
          <Select
            value={draft.effectiveScope ?? ''}
            onValueChange={(value) => draft.setScope(value as CardTabScope)}
            disabled={draft.availableScopes.length <= 1}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {draft.validScopes.map((item) => {
                const available = hostContext ? isScopeAvailableInContext(item, hostContext) : true;
                return (
                  <SelectItem key={item} value={item} disabled={!available}>
                    {ui.cardSourceTabs.scopes[hostKind][item]}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
          {missingProject ? (
            <p className="text-xs text-muted-foreground">{ui.cardSourceTabs.noProjectHint}</p>
          ) : null}
          {missingFolder ? (
            <p className="text-xs text-muted-foreground">{ui.cardSourceTabs.noFolderHint}</p>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1">
        <label className="text-xs font-medium text-muted-foreground">
          {ui.cardSourceTabs.titleLabel}
        </label>
        <Input
          value={draft.displayedTitle}
          maxLength={CARD_TAB_LIMITS.titleMax}
          placeholder={ui.cardSourceTabs.titlePlaceholder}
          className="h-8"
          onChange={(event) => draft.setTitle(event.target.value)}
        />
      </div>
    </div>
  );
}
