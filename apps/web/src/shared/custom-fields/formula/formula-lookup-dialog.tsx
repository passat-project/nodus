import { useEffect, useMemo, useRef, useState } from 'react';
import type { CustomFieldDefinition, FormulaRegistryLookup } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useRegistries } from '../../registries/api/registries-api.js';

const NO_UPPER = '__none__';

/**
 * Диалог настройки ВПР по реестру (`registry_lookup`, #636):
 * выбор целевого реестра, режима поиска (`exact` / `interval`), атрибута-ключа
 * текущей записи, колонки поиска, опциональной верхней границы и возвращаемой колонки.
 */
export function FormulaLookupDialog({
  open,
  initial,
  ownDefinitions,
  allDefinitions,
  onClose,
  onApply,
}: {
  open: boolean;
  initial: FormulaRegistryLookup | null;
  ownDefinitions: readonly CustomFieldDefinition[];
  allDefinitions: readonly CustomFieldDefinition[];
  onClose: () => void;
  onApply: (lookup: FormulaRegistryLookup) => void;
}) {
  const { data: registries = [] } = useRegistries({ enabled: open });
  const defaultKeyNumber =
    initial?.lookup.kind === 'field'
      ? String(initial.lookup.number)
      : String(ownDefinitions[0]?.number ?? '');

  const [registryId, setRegistryId] = useState(initial?.registryId ?? '');
  const [mode, setMode] = useState<'exact' | 'interval'>(initial?.mode ?? 'exact');
  const [keyAttr, setKeyAttr] = useState(defaultKeyNumber);
  const [matchAttr, setMatchAttr] = useState(initial ? String(initial.matchAttr) : '');
  const [upperAttr, setUpperAttr] = useState(
    initial?.upperAttr !== undefined ? String(initial.upperAttr) : NO_UPPER,
  );
  const [returnAttr, setReturnAttr] = useState(initial ? String(initial.returnAttr) : '');
  const [scope, setScope] = useState<'all' | 'project' | 'folder'>(initial?.scope ?? 'all');
  const ownDefsRef = useRef(ownDefinitions);
  ownDefsRef.current = ownDefinitions;

  useEffect(() => {
    if (!open) return;
    setRegistryId(initial?.registryId ?? '');
    setMode(initial?.mode ?? 'exact');
    setKeyAttr(
      initial?.lookup.kind === 'field'
        ? String(initial.lookup.number)
        : String(ownDefsRef.current[0]?.number ?? ''),
    );
    setMatchAttr(initial ? String(initial.matchAttr) : '');
    setUpperAttr(initial?.upperAttr !== undefined ? String(initial.upperAttr) : NO_UPPER);
    setReturnAttr(initial ? String(initial.returnAttr) : '');
    setScope(initial?.scope ?? 'all');
  }, [open, initial]);

  const registryFields = useMemo(
    () =>
      registryId ? allDefinitions.filter((d) => d.bindings.registryIds.includes(registryId)) : [],
    [allDefinitions, registryId],
  );

  const canSave = Boolean(registryId && keyAttr && matchAttr && returnAttr);
  const t = ui.registries.formula;
  const st = ui.registries.steps;

  function submit() {
    if (!canSave) return;
    const keyDef = ownDefinitions.find((d) => String(d.number) === keyAttr);
    const lookup: FormulaRegistryLookup = {
      kind: 'registry_lookup',
      registryId,
      mode,
      lookup: {
        kind: 'field',
        source: { kind: 'self' },
        number: Number(keyAttr),
        ...(keyDef ? { name: keyDef.name } : {}),
      },
      matchAttr: Number(matchAttr),
      ...(mode === 'interval' && upperAttr !== NO_UPPER ? { upperAttr: Number(upperAttr) } : {}),
      returnAttr: Number(returnAttr),
      scope,
    };
    onApply(lookup);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t.lookupTitle}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-label text-muted-foreground">{st.pickRegistry}</span>
            <Select
              value={registryId}
              onValueChange={(nextId) => {
                setRegistryId(nextId);
                setMatchAttr('');
                setUpperAttr(NO_UPPER);
                setReturnAttr('');
              }}
            >
              <SelectTrigger aria-label={st.pickRegistry}>
                <SelectValue placeholder={st.pickRegistry} />
              </SelectTrigger>
              <SelectContent position="popper">
                {registries.map((reg) => (
                  <SelectItem key={reg.id} value={reg.id}>
                    {reg.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-label text-muted-foreground">{t.lookupKey}</span>
            <Select value={keyAttr} onValueChange={setKeyAttr}>
              <SelectTrigger aria-label={t.lookupKey}>
                <SelectValue placeholder={t.lookupKey} />
              </SelectTrigger>
              <SelectContent position="popper">
                {ownDefinitions.map((def) => (
                  <SelectItem key={def.id} value={String(def.number)}>
                    {def.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <span className="text-label text-muted-foreground">{t.lookupModeLabel}</span>
              <Select value={mode} onValueChange={(v) => setMode(v as 'exact' | 'interval')}>
                <SelectTrigger aria-label={t.lookupModeLabel}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="exact">{t.lookupModeExact}</SelectItem>
                  <SelectItem value="interval">{t.lookupModeInterval}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-label text-muted-foreground">{t.lookupScope}</span>
              <Select
                value={scope}
                onValueChange={(v) => setScope(v as 'all' | 'project' | 'folder')}
              >
                <SelectTrigger aria-label={t.lookupScope}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="all">{st.scopeAll}</SelectItem>
                  <SelectItem value="project">{st.scopeProject}</SelectItem>
                  <SelectItem value="folder">{st.scopeFolder}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-label text-muted-foreground">{t.lookupMatchColumn}</span>
            <Select
              value={matchAttr}
              disabled={registryFields.length === 0}
              onValueChange={setMatchAttr}
            >
              <SelectTrigger aria-label={t.lookupMatchColumn}>
                <SelectValue placeholder={t.lookupMatchColumn} />
              </SelectTrigger>
              <SelectContent position="popper">
                {registryFields.map((def) => (
                  <SelectItem key={def.id} value={String(def.number)}>
                    {def.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {mode === 'interval' ? (
            <div className="flex flex-col gap-1">
              <span className="text-label text-muted-foreground">{t.lookupUpperColumn}</span>
              <Select
                value={upperAttr}
                disabled={registryFields.length === 0}
                onValueChange={setUpperAttr}
              >
                <SelectTrigger aria-label={t.lookupUpperColumn}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NO_UPPER}>—</SelectItem>
                  {registryFields.map((def) => (
                    <SelectItem key={def.id} value={String(def.number)}>
                      {def.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <span className="text-label text-muted-foreground">{t.lookupReturnColumn}</span>
            <Select
              value={returnAttr}
              disabled={registryFields.length === 0}
              onValueChange={setReturnAttr}
            >
              <SelectTrigger aria-label={t.lookupReturnColumn}>
                <SelectValue placeholder={t.lookupReturnColumn} />
              </SelectTrigger>
              <SelectContent position="popper">
                {registryFields.map((def) => (
                  <SelectItem key={def.id} value={String(def.number)}>
                    {def.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {ui.common.cancel}
          </Button>
          <Button type="button" disabled={!canSave} onClick={submit}>
            {ui.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
