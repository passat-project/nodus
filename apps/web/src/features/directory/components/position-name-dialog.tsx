import { useEffect, useRef, useState } from 'react';
import type { Position } from '@nodus/contracts';
import { ErrorCode, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';

import { ApiError } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';

/** Нормализация названия для проверки дубля: регистр, пробелы по краям и
 *  внутри (для пользователя «Ведущий  инженер» и «ведущий инженер» — одно). */
export function normalizePositionName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru');
}

/**
 * Имя должности (#768, вердикты 13 и 17.11.2026; режим правки — #1151):
 * одно поле для создания и переименования. Дубли проверяются ДО запроса (без
 * учёта регистра) и показываются в диалоге — раньше совпадение давало
 * системный тост P2002 внизу справа. Сервер повторяет проверку (409
 * DIRECTORY_POSITION_EXISTS); у правки собственное имя дублем не считается.
 */
export function PositionNameDialog({
  open,
  position = null,
  existingNames,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  /** Должность для переименования; null — создание новой. */
  position?: Position | null;
  /** Названия всех видимых должностей (активных) для проверки дубля. */
  existingNames: readonly string[];
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editing = position !== null;

  useEffect(() => {
    if (!open) return;
    setName(position?.name ?? '');
    setError(null);
    setPending(false);
  }, [open, position?.id, position?.name]);

  async function submit() {
    if (pending) return;
    const value = name.trim();
    if (!value) {
      setError(ui.employees.positionNameRequired);
      inputRef.current?.focus();
      return;
    }
    const normalized = normalizePositionName(value);
    const own = position ? normalizePositionName(position.name) : null;
    if (normalized !== own && existingNames.includes(normalized)) {
      setError(ui.employees.positionExists);
      return;
    }
    setPending(true);
    try {
      await onSubmit(value);
      onOpenChange(false);
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        (cause.code === ErrorCode.DIRECTORY_POSITION_EXISTS || cause.code === ErrorCode.CONFLICT)
      ) {
        setError(ui.employees.positionExists);
      } else {
        toastApiError(cause);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent className="w-full bg-card sm:max-w-sm">
        <DialogTitle className="text-base font-semibold text-foreground">
          {editing ? ui.employees.positionRenameTitle : ui.employees.positionCreateTitle}
        </DialogTitle>
        <div className="flex flex-col gap-1.5">
          <Input
            ref={inputRef}
            autoFocus
            value={name}
            aria-invalid={error !== null || undefined}
            aria-describedby={error ? 'position-name-error' : undefined}
            placeholder={ui.employees.positionNamePlaceholder}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
          {error && (
            <span id="position-name-error" className="text-xs text-destructive">
              {error}
            </span>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
            {ui.common.cancel}
          </Button>
          <Button disabled={pending} onClick={() => void submit()}>
            {editing ? ui.common.save : ui.common.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
