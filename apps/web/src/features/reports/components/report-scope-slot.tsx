import { useMemo, useState } from 'react';
import { Building2, Check, ChevronDown, Folder, User } from 'lucide-react';
import { filterSmartSearch, ui, type ReportDetail } from '@nodus/contracts';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import {
  EntityPickerOption,
  EntityPickerPopover,
} from '../../../shared/ui/entity-picker-popover.js';
import { MobileOptionPicker } from '../../../shared/ui/mobile-option-picker.js';
import { ProjectIdentityIcon } from '../../../shared/ui/project-identity-icon.js';
import type { PreviewOption } from './report-header.js';

export interface ReportScopeSlotProps {
  report: ReportDetail;
  needsProjectPicker: boolean;
  needsPortfolioPicker: boolean;
  previewProjects: readonly PreviewOption[];
  previewPortfolios: readonly PreviewOption[];
  previewProjectId: string;
  previewPortfolioId: string;
  previewLoading?: boolean;
  previewError?: boolean;
  onRetryPreview?: () => void;
  onPreviewProjectIdChange: (value: string) => void;
  onPreviewPortfolioIdChange: (value: string) => void;
}

/**
 * Слот рамки данных в шапке отчёта (`toolbarLeftSlot`, #1466, #1939): пилюля
 * «Только мои данные» для личных отчётов и пикер проекта/портфеля с умным поиском и
 * однострочным отображением через `EntityPickerPopover` для шаблонов (#1869).
 */
export function ReportScopeSlot({
  report,
  needsProjectPicker,
  needsPortfolioPicker,
  previewProjects,
  previewPortfolios,
  previewProjectId,
  previewPortfolioId,
  previewLoading = false,
  previewError = false,
  onRetryPreview,
  onPreviewProjectIdChange,
  onPreviewPortfolioIdChange,
}: ReportScopeSlotProps) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Сбрасываем поисковый запрос при закрытии поповера во время рендера (канон React).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setQuery('');
  }

  const isProject = report.scopeKind === 'project';
  const options = isProject ? previewProjects : previewPortfolios;
  // Для портфелей `previewPortfolios` всегда содержит синтетический пункт `'all'`, поэтому
  // наличие загруженных с сервера вариантов проверяем без учёта `'all'` (#1939).
  const hasLoadedOptions = isProject ? options.length > 0 : options.some((opt) => opt.id !== 'all');
  const trimmedQuery = query.trim();

  const filteredOptions = useMemo(() => {
    if (!open || !trimmedQuery) return options;
    return filterSmartSearch(options, trimmedQuery, (opt) => `${opt.code ?? ''} ${opt.name}`);
  }, [open, options, trimmedQuery]);

  const mobileOptions = useMemo(
    () =>
      isMobile
        ? options.map((opt) => ({
            id: opt.id,
            label: opt.code ? `${opt.code} — ${opt.name}` : opt.name,
            icon: isProject ? (
              <ProjectIdentityIcon color={opt.color ?? 'blue'} className="size-6 shrink-0" />
            ) : undefined,
          }))
        : [],
    [isMobile, isProject, options],
  );

  if (report.scopeKind === 'personal') {
    return (
      <span
        title={ui.reports.header.personalScopeTooltip}
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 text-xs font-medium text-foreground"
      >
        <User className="size-3 shrink-0 text-muted-foreground" />
        <span className="optical-center whitespace-nowrap">
          {ui.reports.header.personalScopeBadge}
        </span>
      </span>
    );
  }
  if (report.scopeKind !== 'project' && report.scopeKind !== 'portfolio') return null;

  const ScopeIcon = isProject ? Folder : Building2;
  const prefix = isProject
    ? `${ui.reports.filters.projectPrefix}:`
    : `${ui.reports.filters.portfolioPrefix}:`;

  if (isProject ? !needsProjectPicker : !needsPortfolioPicker) {
    const scopeId = isProject ? report.projectId : report.portfolioId;
    const name =
      options.find((opt) => opt.id === scopeId)?.name ?? ui.reports.projectTab.ownReportBadge;
    return (
      <span
        title={name}
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 text-xs font-medium text-foreground"
      >
        <ScopeIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="optical-center text-muted-foreground">{prefix}</span>
        <span className="optical-center max-w-[260px] truncate">{name}</span>
      </span>
    );
  }

  const pickerId = isProject ? previewProjectId : previewPortfolioId;
  const activeOption = options.find((opt) => opt.id === pickerId);
  const placeholder = isProject
    ? ui.reports.header.selectProjectPlaceholder
    : ui.reports.header.selectPortfolioPlaceholder;
  const pickerName = activeOption?.name ?? placeholder;
  const onSelect = isProject ? onPreviewProjectIdChange : onPreviewPortfolioIdChange;
  const fieldLabel = isProject
    ? ui.reports.filters.projectPrefix
    : ui.reports.filters.portfolioPrefix;

  const trigger = (
    <button
      type="button"
      title={activeOption?.code ? `${activeOption.code} — ${pickerName}` : pickerName}
      className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ScopeIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="optical-center text-muted-foreground">{prefix}</span>
      <span className="optical-center max-w-[260px] truncate">{pickerName}</span>
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
    </button>
  );

  if (isMobile) {
    return (
      <MobileOptionPicker
        label={fieldLabel}
        value={pickerId || undefined}
        loading={previewLoading && !hasLoadedOptions}
        allowClear={false}
        placeholder={placeholder}
        choose={(next) => {
          if (next) onSelect(next);
        }}
        options={mobileOptions}
      >
        {trigger}
      </MobileOptionPicker>
    );
  }

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={setOpen}
      width="inline"
      trigger={trigger}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={ui.common.searchPlaceholder}
      searchAriaLabel={`${ui.common.searchPlaceholder}: ${fieldLabel}`}
      isLoading={previewLoading && !hasLoadedOptions}
      isError={previewError && !hasLoadedOptions}
      onRetry={onRetryPreview}
      isEmpty={filteredOptions.length === 0}
      emptyText={ui.filters.notFound}
    >
      {open
        ? filteredOptions.map((opt) => {
            const selected = opt.id === pickerId;
            const tooltip = opt.code ? `${opt.code} — ${opt.name}` : opt.name;
            return (
              <EntityPickerOption
                key={opt.id}
                selected={selected}
                onSelect={() => {
                  onSelect(opt.id);
                  setOpen(false);
                }}
              >
                {isProject ? (
                  <ProjectIdentityIcon
                    color={opt.color ?? 'blue'}
                    className="size-[1.2rem] shrink-0"
                  />
                ) : (
                  <Building2
                    className="size-[0.8rem] shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden
                  />
                )}
                <span className="min-w-0 flex-1 truncate" title={tooltip}>
                  {opt.code ? (
                    <span className="font-mono text-label-sm text-muted-foreground">
                      {opt.code}
                    </span>
                  ) : null}
                  {opt.code ? ' ' : null}
                  {opt.name}
                </span>
                {selected ? (
                  <Check
                    className="size-[0.8rem] shrink-0 text-primary"
                    strokeWidth={2}
                    aria-hidden
                  />
                ) : null}
              </EntityPickerOption>
            );
          })
        : null}
    </EntityPickerPopover>
  );
}
