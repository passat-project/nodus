import { Building2, ChevronDown, Folder, User } from 'lucide-react';
import { ui, type ReportDetail } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import type { PreviewOption } from './report-header.js';

export interface ReportScopeSlotProps {
  report: ReportDetail;
  needsProjectPicker: boolean;
  needsPortfolioPicker: boolean;
  previewProjects: readonly PreviewOption[];
  previewPortfolios: readonly PreviewOption[];
  previewProjectId: string;
  previewPortfolioId: string;
  onPreviewProjectIdChange: (value: string) => void;
  onPreviewPortfolioIdChange: (value: string) => void;
}

/**
 * Слот рамки данных в шапке отчёта (`toolbarLeftSlot`, #1466): пилюля
 * «Только мои данные» для личных отчётов и пикер проекта/портфеля для
 * проектных/портфельных отчётов, когда предпросмотр идёт без контекста (#1869).
 */
export function ReportScopeSlot({
  report,
  needsProjectPicker,
  needsPortfolioPicker,
  previewProjects,
  previewPortfolios,
  previewProjectId,
  previewPortfolioId,
  onPreviewProjectIdChange,
  onPreviewPortfolioIdChange,
}: ReportScopeSlotProps) {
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

  const isProject = report.scopeKind === 'project';
  const ScopeIcon = isProject ? Folder : Building2;
  const prefix = isProject
    ? `${ui.reports.filters.projectPrefix}:`
    : `${ui.reports.filters.portfolioPrefix}:`;
  const options = isProject ? previewProjects : previewPortfolios;

  if (isProject ? !needsProjectPicker : !needsPortfolioPicker) {
    const scopeId = isProject ? report.projectId : report.portfolioId;
    const name =
      options.find((opt) => opt.id === scopeId)?.name ?? ui.reports.projectTab.ownReportBadge;
    return (
      <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-muted/40 px-2.5 text-xs font-medium text-foreground">
        <ScopeIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-muted-foreground">{prefix}</span>
        <span className="max-w-[260px] truncate leading-normal">{name}</span>
      </span>
    );
  }

  const pickerId = isProject ? previewProjectId : previewPortfolioId;
  const pickerName =
    options.find((opt) => opt.id === pickerId)?.name ?? ui.reports.header.selectProjectPlaceholder;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ScopeIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-muted-foreground">{prefix}</span>
          <span className="max-w-[260px] truncate leading-normal">{pickerName}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuRadioGroup
          value={pickerId}
          onValueChange={isProject ? onPreviewProjectIdChange : onPreviewPortfolioIdChange}
        >
          {options.map((opt) => (
            <DropdownMenuRadioItem key={opt.id} value={opt.id}>
              {opt.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
