import { useState } from 'react';
import { filtersStrings, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';

import type { ApplyDefaultsConfirmOptions, ApplyDefaultsTarget } from './apply-defaults-target.js';

/**
 * Диалог подтверждения команды Администратора «Применить для всех» (#1319, §4c).
 * Две предвыбранные галочки: закрепить фильтр по умолчанию всем (с перебитием старых
 * личных скрепок по эпохе) и раскатить текущий набор видимых полей панели.
 * Явно отображает, что именно закрепится (общий / повышение личного / готовый /
 * сохранение несохранённых условий / явный сброс), исключая молчаливый сброс в `null`.
 */
export function ApplyDefaultsForAllDialog({
  open,
  onOpenChange,
  includeColumnsActive,
  columnsMode = 'columns',
  target = { kind: 'clear' },
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Закреплён ли за текущим фильтром свой набор колонок/полей карточек (`includeColumns === true`). */
  includeColumnsActive: boolean;
  /** Режим подписей сохранённого состава полей: колонки таблицы или поля карточек канбана (#1925). */
  columnsMode?: 'columns' | 'card_fields';
  /** Вычисленная цель закрепления по умолчанию (для явного пояснения и защиты от сброса). */
  target?: ApplyDefaultsTarget;
  busy?: boolean;
  onConfirm: (opts: ApplyDefaultsConfirmOptions) => void;
}) {
  const [applyDefaultFilter, setApplyDefaultFilter] = useState(true);
  const [applyVisibleFields, setApplyVisibleFields] = useState(true);
  const [draftName, setDraftName] = useState(target.kind === 'draft' ? target.suggestedName : '');
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setApplyDefaultFilter(true);
      setApplyVisibleFields(true);
      setDraftName(target.kind === 'draft' ? target.suggestedName : '');
    }
  }

  const s = filtersStrings.applyForAll;
  const needsDraftName = applyDefaultFilter && target.kind === 'draft';
  const canSubmit =
    (applyDefaultFilter || applyVisibleFields) &&
    (!needsDraftName || draftName.trim().length > 0) &&
    !busy;

  /** Собирает параметры подтверждения с учётом типа закрепляемой цели. */
  const handleConfirm = () => {
    const base: ApplyDefaultsConfirmOptions = {
      applyDefaultFilter,
      applyVisibleFields,
    };
    if (applyDefaultFilter) {
      if (target.kind === 'company') {
        base.targetViewId = target.view.id;
      } else if (target.kind === 'personal') {
        base.targetViewId = target.view.id;
        base.promoteActivePersonalView = true;
      } else if (target.kind === 'builtin') {
        base.targetBuiltinId = target.builtinId;
      } else if (target.kind === 'draft') {
        base.newCompanyViewName = draftName.trim();
        base.treeOverride = target.tree;
        base.includeColumns = target.includeColumns;
        if (target.taskScope) base.taskScope = target.taskScope;
      } else {
        base.allowClearDefault = true;
      }
    }
    onConfirm(base);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[26rem]" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{s.title}</DialogTitle>
          <DialogDescription>{s.description}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 py-1">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-md p-1.5 hover:bg-accent/50">
            <Checkbox
              checked={applyDefaultFilter}
              onCheckedChange={(v) => setApplyDefaultFilter(v === true)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">{s.applyDefaultFilter}</div>
              <div className="text-xs text-muted-foreground">{s.applyDefaultFilterHint}</div>
            </div>
          </label>

          {applyDefaultFilter ? (
            <div className="ml-7 flex flex-col gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-foreground">
              {target.kind === 'company' ? (
                <span>{s.targetCompanyHint(target.view.name)}</span>
              ) : target.kind === 'personal' ? (
                <span>{s.targetPersonalHint(target.view.name)}</span>
              ) : target.kind === 'builtin' ? (
                <span>{s.targetBuiltinHint(target.label)}</span>
              ) : target.kind === 'draft' ? (
                <>
                  <span>{s.targetDraftHint}</span>
                  <Input
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder={s.targetDraftNamePlaceholder}
                    aria-label={s.targetDraftNameLabel}
                    className="h-8 bg-background text-xs"
                  />
                </>
              ) : (
                <span className="text-muted-foreground">{s.targetClearHint}</span>
              )}
            </div>
          ) : null}

          <label className="flex cursor-pointer items-start gap-2.5 rounded-md p-1.5 hover:bg-accent/50">
            <Checkbox
              checked={applyVisibleFields}
              onCheckedChange={(v) => setApplyVisibleFields(v === true)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">{s.applyVisibleFields}</div>
              <div className="text-xs text-muted-foreground">{s.applyVisibleFieldsHint}</div>
            </div>
          </label>

          {includeColumnsActive && applyDefaultFilter ? (
            <div className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              {columnsMode === 'card_fields' ? s.cardFieldsNotice : s.columnsNotice}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={handleConfirm}>
            {s.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
