import type { ReactNode } from 'react';
import type { ProjectSchemeProblem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FolderSync,
  Link2,
  Plus,
  Save,
} from 'lucide-react';

/** Верхняя компактная панель инструментов холста схемы проекта (#38 п.1, п.18). */
export function SchemeEditorToolbar({
  leading,
  readOnly,
  canAddCard,
  canAddEdge,
  canSyncAreas,
  errorProblems,
  warningProblems = [],
  showSaveButton,
  dirty,
  saving,
  onAddCard,
  onAddEdge,
  onSyncAreas,
  onSave,
}: {
  /** Левый слот панели (переключатель режимов схемы типа). */
  leading?: ReactNode;
  readOnly: boolean;
  canAddCard: boolean;
  canAddEdge: boolean;
  canSyncAreas: boolean;
  errorProblems: readonly ProjectSchemeProblem[];
  warningProblems?: readonly ProjectSchemeProblem[];
  showSaveButton: boolean;
  dirty: boolean;
  saving?: boolean;
  onAddCard: () => void;
  onAddEdge: () => void;
  onSyncAreas: () => void;
  onSave?: () => void;
}) {
  const s = ui.projectScheme.scheme;
  const allProblems = [...errorProblems, ...warningProblems];

  return (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-border bg-card px-4">
      <div className="flex shrink-0 items-center gap-1.5">
        {leading ? <div className="mr-1 shrink-0">{leading}</div> : null}
        {!readOnly ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0 whitespace-nowrap"
              disabled={!canAddCard}
              onClick={onAddCard}
            >
              <Plus className="size-4 shrink-0" strokeWidth={1.75} />
              {s.addCard}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0 whitespace-nowrap"
              disabled={!canAddEdge}
              onClick={onAddEdge}
            >
              <Link2 className="size-4 shrink-0" strokeWidth={1.75} />
              {s.addEdge}
            </Button>
            {canSyncAreas ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="shrink-0 whitespace-nowrap"
                onClick={onSyncAreas}
              >
                <FolderSync className="size-4 shrink-0" strokeWidth={1.75} />
                {s.syncAreas}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {allProblems.length > 0 ? (
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={
                  errorProblems.length > 0
                    ? 'optical-center inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-danger/40 bg-danger/10 px-2.5 text-xs font-medium text-danger'
                    : 'optical-center inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-warning/40 bg-warning/10 px-2.5 text-xs font-medium text-warning'
                }
              >
                {errorProblems.length > 0 ? (
                  <>
                    <AlertCircle className="size-4 shrink-0" strokeWidth={2} aria-hidden />
                    <span>{s.problemsCount.replace('{count}', String(errorProblems.length))}</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="size-4 shrink-0" strokeWidth={2} aria-hidden />
                    <span>
                      {s.warningsCount.replace('{count}', String(warningProblems.length))}
                    </span>
                  </>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-3">
              <ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto text-xs">
                {allProblems.map((p, idx) => (
                  <li
                    key={`${p.code}-${p.elementId}-${idx}`}
                    className="flex items-start gap-2 text-foreground"
                  >
                    {p.severity === 'error' ? (
                      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" strokeWidth={2} />
                    ) : (
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0 text-warning"
                        strokeWidth={2}
                      />
                    )}
                    <span>{s.problems[p.code] ?? p.code}</span>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        ) : (
          <span className="optical-center inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-muted/30 px-2.5 text-xs text-muted-foreground">
            <CheckCircle2 className="size-4 shrink-0 text-success" strokeWidth={2} aria-hidden />
            <span>{s.noProblems}</span>
          </span>
        )}
        {showSaveButton && !readOnly && onSave ? (
          <Button
            type="button"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            disabled={!dirty || saving || errorProblems.length > 0}
            onClick={onSave}
          >
            <Save className="size-4 shrink-0" strokeWidth={1.75} />
            {saving ? s.savingScheme : s.saveScheme}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
