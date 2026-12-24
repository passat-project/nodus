import { useEffect, useMemo, useRef, useState } from 'react';
import { FilePlus2, Search, Sparkles } from 'lucide-react';
import {
  filterWithLayoutFallback,
  ui,
  type CreateReportBody,
  type ReportFolder,
  type ReportScopeKind,
  type ReportSection,
  type ReportSummary,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { buildCopyReportTitle } from '../pages/report-copy-title.js';

const NO_FOLDER = '__root__';

interface ReportCreateDialogProps {
  open: boolean;
  section: ReportSection;
  folders: readonly ReportFolder[];
  templates: readonly ReportSummary[];
  initialFolderId?: string | null;
  initialTemplateId?: string | null;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (body: CreateReportBody) => void;
}

/**
 * Диалог создания отчёта / шаблона (#1466):
 * - статичный габарит окна (`Δh = 0px`): при загрузке шаблонов и при 20+ шаблонах форма
 *   (название, описание, рамка, папка) и футер всегда остаются на месте без скачков высоты;
 * - «Пустой отчёт» закреплён сверху, а галерея шаблонов живёт в выделенной прокручиваемой
 *   области фиксированной высоты с быстрым поиском по названию и описанию.
 */
export function ReportCreateDialog({
  open,
  section,
  folders,
  templates,
  initialFolderId = null,
  initialTemplateId = null,
  pending,
  onOpenChange,
  onSubmit,
}: ReportCreateDialogProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [templateSearch, setTemplateSearch] = useState('');
  const [sourceTemplateId, setSourceTemplateId] = useState<string | null>(initialTemplateId);
  const [scopeKind, setScopeKind] = useState<ReportScopeKind>('company');
  const [folderId, setFolderId] = useState<string | null>(initialFolderId);
  const [visibleToAll, setVisibleToAll] = useState(true);

  const wasOpenRef = useRef(false);
  const titleDirtyRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    titleDirtyRef.current = false;
    setTemplateSearch('');
    setFolderId(initialFolderId);
    setSourceTemplateId(initialTemplateId);
    const tpl = initialTemplateId ? templates.find((t) => t.id === initialTemplateId) : null;
    setTitle(tpl ? buildCopyReportTitle(tpl.title, ui.reports.labels.copySuffix) : '');
    setDescription(tpl?.description ?? '');
    setScopeKind(tpl?.scopeKind ?? (section === 'personal' ? 'personal' : 'company'));
    setVisibleToAll(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- первичная инициализация строго при открытии
  }, [open, initialFolderId, initialTemplateId]);

  useEffect(() => {
    if (!open || !initialTemplateId || titleDirtyRef.current) return;
    const tpl = templates.find((t) => t.id === initialTemplateId);
    if (!tpl) return;
    setTitle((prev) =>
      prev ? prev : buildCopyReportTitle(tpl.title, ui.reports.labels.copySuffix),
    );
    setDescription((prev) => (prev ? prev : (tpl.description ?? '')));
    setScopeKind(tpl.scopeKind);
  }, [initialTemplateId, open, templates]);

  // Поиск шаблонов отчёта с автоматическим переключением раскладки.
  const filteredTemplates = useMemo(
    () =>
      filterWithLayoutFallback(
        templates,
        templateSearch,
        (tpl, needle) =>
          tpl.title.toLowerCase().includes(needle) ||
          (tpl.description ?? '').toLowerCase().includes(needle),
      ),
    [templateSearch, templates],
  );

  const trimmedTitle = title.trim();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onInteractOutside={(e) => e.preventDefault()}
        className="flex max-h-[85vh] flex-col gap-4 sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{ui.reports.dialogs.createTitle}</DialogTitle>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!trimmedTitle || pending) return;
            onSubmit({
              title: trimmedTitle,
              description: description.trim() || undefined,
              section,
              scopeKind,
              icon: 'chart',
              folderId,
              sourceReportId: sourceTemplateId ?? undefined,
              visibleToAll: section === 'shared' ? visibleToAll : false,
            });
          }}
          className="flex min-h-0 flex-1 flex-col gap-4"
        >
          {/* Выбор основы: фиксированный по высоте блок с поиском и скроллом, рассчитанный на 20+ шаблонов */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-label font-semibold tracking-[0.06em] uppercase text-muted-foreground">
                {ui.reports.dialogs.createFromTemplate}
              </div>
              {templates.length > 4 ? (
                <div className="relative w-52">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={templateSearch}
                    onChange={(e) => setTemplateSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault();
                    }}
                    placeholder={ui.reports.dialogs.templateSearchPlaceholder}
                    className="h-7 pl-8 text-xs"
                  />
                </div>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setSourceTemplateId(null)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors',
                sourceTemplateId === null
                  ? 'border-primary bg-primary/8'
                  : 'border-border bg-muted/25 hover:bg-accent/50',
              )}
            >
              <FilePlus2 className="size-4 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">
                  {ui.reports.dialogs.blankReport}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {ui.reports.dialogs.blankReportHint}
                </div>
              </div>
            </button>

            {/* Фиксированная высота контейнера исключает прыжок диалога при загрузке и вмещает 20+ шаблонов */}
            <div className="h-40 overflow-y-auto rounded-xl border border-border/80 bg-muted/20 p-2">
              {filteredTemplates.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  {ui.reports.dialogs.templateSearchEmpty}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filteredTemplates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        setSourceTemplateId(tpl.id);
                        if (!title.trim()) setTitle(tpl.title);
                        setScopeKind(tpl.scopeKind);
                      }}
                      className={cn(
                        'flex items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors',
                        sourceTemplateId === tpl.id
                          ? 'border-primary bg-primary/8'
                          : 'border-border/80 bg-card hover:bg-accent/50',
                      )}
                    >
                      <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-foreground">
                          {tpl.title}
                        </div>
                        {tpl.description ? (
                          <div className="line-clamp-2 text-xs text-muted-foreground">
                            {tpl.description}
                          </div>
                        ) : null}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {ui.reports.dialogs.fieldTitle}
              </label>
              <Input
                value={title}
                maxLength={120}
                autoFocus
                onChange={(e) => {
                  titleDirtyRef.current = true;
                  setTitle(e.target.value);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {ui.reports.dialogs.fieldDescription}
              </label>
              <Input
                value={description}
                maxLength={400}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  {ui.reports.dialogs.fieldScopeKind}
                </label>
                <Select value={scopeKind} onValueChange={(v) => setScopeKind(v as ReportScopeKind)}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="personal">{ui.reports.tree.scopeBadges.personal}</SelectItem>
                    <SelectItem value="company">{ui.reports.tree.scopeBadges.company}</SelectItem>
                    <SelectItem value="portfolio">
                      {ui.reports.tree.scopeBadges.portfolio}
                    </SelectItem>
                    <SelectItem value="project">{ui.reports.tree.scopeBadges.project}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  {ui.reports.dialogs.fieldFolder}
                </label>
                <Select
                  value={folderId ?? NO_FOLDER}
                  onValueChange={(v) => setFolderId(v === NO_FOLDER ? null : v)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value={NO_FOLDER}>{ui.reports.dialogs.noFolder}</SelectItem>
                    {folders.map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {section === 'shared' ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
                <span className="text-xs font-medium text-foreground">
                  {ui.reports.dialogs.fieldVisibleToAll}
                </span>
                <Switch checked={visibleToAll} onCheckedChange={setVisibleToAll} />
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {ui.home.dashboard.cancel}
            </Button>
            <Button type="submit" disabled={!trimmedTitle || pending}>
              {ui.reports.tree.createReport}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
