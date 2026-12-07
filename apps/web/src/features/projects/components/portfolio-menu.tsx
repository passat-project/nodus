import { useEffect, useState } from 'react';
import { ChevronDown, FolderTree, Plus } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { PortfolioCreateField } from './portfolio-create-field.js';
import { PortfolioFoldersList } from './portfolio-folders-list.js';
import {
  folderLabel,
  type PortfolioFolder,
  type PortfolioFolderTree,
} from '../lib/portfolio-folders.js';

export type FolderSelection = string;

export interface PortfolioMenuProps {
  tree: PortfolioFolderTree;
  /** Выбранная папка: `all`, `none` или uuid портфеля. */
  selection: FolderSelection;
  canCreate: boolean;
  /** Переименование/удаление — `project.manage` (сервер — истина). */
  canManage: boolean;
  /** Подпись «Все проекты»: в режиме «Мои» — «Мои проекты» (#559). */
  allLabel?: string;
  onCreate: (name: string) => void;
  onSelect: (folder: FolderSelection) => void;
  onRename: (folder: PortfolioFolder) => void;
  /** Удаление портфеля навсегда: проекты перейдут в «Без портфеля». */
  onDelete: (folder: PortfolioFolder) => void;
}

/**
 * «Портфели» — кнопка журнала «Проекты» в строке инструментов, сразу после
 * «Создать» (как в Битрикс24; решения 02.11 и 16.11.2026: портфель — ПАПКА
 * журнала, но отдельная колонка отбирала у таблицы место). Список папок живёт
 * в поповере той же композиции, что прежняя панель: шапка «ПОРТФЕЛИ» с «+»,
 * строки с иконками и счётчиками (действует / всего), «Без портфеля»; у каждой
 * папки — «⋯» с настройкой (переименовать/удалить) прямо в списке. Клик по
 * строке — серверный фильтр `portfolioId` журнала.
 *
 * Подпись кнопки (вердикт владельца 13.11.2026): выбранная папка называет саму
 * кнопку — «Портфели» по умолчанию, имя портфеля после выбора; в строке
 * фильтров выбранная папка НЕ дублируется чипом. Вид кнопки не меняется:
 * постоянный нейтральный стиль, без подсветки выбора (её видно галочкой в
 * списке). Строки журнала не перетаскиваются на папки (#1014, решение
 * владельца 24.11.2026): поповер — только выбор фильтра и настройка папок,
 * портфель проекта меняется в окне его правки.
 */
export function PortfolioMenu({
  tree,
  selection,
  canCreate,
  canManage,
  allLabel = ui.projects.portfolioAllProjects,
  onCreate,
  onSelect,
  onRename,
  onDelete,
}: PortfolioMenuProps) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  // Список закрыли — незавершённое создание не должно «висеть» до следующего
  // открытия.
  useEffect(() => {
    if (!open) setCreating(false);
  }, [open]);

  const selectFolder = (folder: FolderSelection) => {
    onSelect(folder);
    setOpen(false);
  };
  /** Настройка папки из строки списка: поповер закрывается, открывается окно. */
  const setupFolder = (run: (folder: PortfolioFolder) => void) => (folder: PortfolioFolder) => {
    setOpen(false);
    run(folder);
  };

  // Подпись кнопки: имя выбранной папки; «Портфели» — когда фильтра нет.
  const triggerLabel =
    selection === tree.all.id
      ? ui.projects.portfoliosTitle
      : folderLabel(tree, selection, { all: allLabel, none: ui.projects.portfolioNone });

  const hasSelection = selection !== tree.all.id;
  const triggerButton = (
    <button
      type="button"
      aria-label={`${ui.projects.portfoliosTitle}: ${triggerLabel}`}
      aria-expanded={open}
      title={triggerLabel}
      onClick={isMobile ? () => setOpen(true) : undefined}
      className={cn(
        'flex min-w-0 shrink-0 items-center whitespace-nowrap transition-colors focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30',
        isMobile
          ? cn(
              'h-10 max-w-full gap-1.5 rounded-xl border px-3 text-sm font-medium',
              hasSelection
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-input bg-card text-foreground active:bg-accent',
            )
          : 'h-8 gap-1.5 rounded-lg border border-input px-2.5 text-sm text-muted-foreground hover:bg-accent/40 hover:text-foreground',
      )}
    >
      <FolderTree className={cn('shrink-0', isMobile ? 'size-4' : 'size-3.5')} aria-hidden />
      <span className={cn('min-w-0 truncate', !isMobile && 'max-w-52')}>{triggerLabel}</span>
      <ChevronDown
        className={cn('size-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')}
        aria-hidden
      />
    </button>
  );

  const listBody = (
    <>
      {creating ? (
        <div className="border-b border-border/60 p-2">
          <PortfolioCreateField
            onCancel={() => setCreating(false)}
            onSubmit={(name) => {
              onCreate(name);
              setCreating(false);
              setOpen(false);
            }}
          />
        </div>
      ) : null}

      <PortfolioFoldersList
        tree={tree}
        selection={selection}
        allLabel={allLabel}
        canManage={canManage}
        onSelect={selectFolder}
        onRename={setupFolder(onRename)}
        onDelete={setupFolder(onDelete)}
      />
    </>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet open={open} onOpenChange={setOpen} title={ui.mobile.sheet.portfolioTitle}>
          <div className="p-2">
            {canCreate && !creating ? (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="mb-1 flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-primary transition-colors active:bg-accent"
              >
                <Plus className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                <span>{ui.projects.portfolioCreate}</span>
              </button>
            ) : null}
            {listBody}
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-[22rem] min-w-0 max-w-[calc(100vw-1rem)] p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        // Меню «⋯» у папки — собственный поповер в портале: его клики и фокус
        // не должны закрывать список портфелей.
        onFocusOutside={(event) => {
          const target = event.target as HTMLElement | null;
          if (target?.closest('[data-radix-popper-content-wrapper]')) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          const target = event.target as HTMLElement | null;
          if (target?.closest('[data-radix-popper-content-wrapper]')) event.preventDefault();
        }}
      >
        <div className="flex h-9 items-center justify-between gap-2 border-b border-border/60 pr-1 pl-2">
          <NodeLabel label={ui.projects.portfoliosTitle} />
          {canCreate ? (
            <button
              type="button"
              aria-label={ui.projects.portfolioCreate}
              title={ui.projects.portfolioCreate}
              onClick={() => setCreating(true)}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          ) : null}
        </div>
        {listBody}
      </PopoverContent>
    </Popover>
  );
}
