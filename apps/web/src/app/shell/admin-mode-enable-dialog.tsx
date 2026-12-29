import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';

import { ApiError } from '../../shared/api-client.js';
import { useAuthStore } from '../../shared/auth-store.js';

/** Преобразует ошибку `POST /auth/admin-mode/enable` в понятное русское сообщение (I15). */
function resolveEnableError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.AUTH_INVALID_CREDENTIALS) {
      return ui.auth.adminModeInvalidPassword;
    }
    const known = errorMessages[error.code as ErrorCode];
    if (known) return known;
  }
  return ui.auth.fallbackError;
}

/**
 * Диалог включения временного «Режима администратора» на 60 минут (#2018).
 * Требует ввод текущего пароля; закрывается только по кнопке «Отмена», Esc или
 * после успешной активации (мимо-клик заблокирован правилом канона).
 */
export function AdminModeEnableDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const enableAdminMode = useAuthStore((s) => s.enableAdminMode);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleClose = () => {
    if (submitting) return;
    setPassword('');
    setShowPassword(false);
    setError(null);
    onOpenChange(false);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await enableAdminMode(password);
      setPassword('');
      setShowPassword(false);
      onOpenChange(false);
    } catch (err) {
      setError(resolveEnableError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{ui.auth.adminModeDialogTitle}</DialogTitle>
            <DialogDescription>{ui.auth.adminModeDialogLead}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="admin-mode-password" className="text-label text-muted-foreground">
              {ui.auth.adminModePasswordLabel}
            </label>
            <div className="relative">
              <Input
                id="admin-mode-password"
                type={showPassword ? 'text' : 'password'}
                autoFocus
                autoComplete="current-password"
                value={password}
                disabled={submitting}
                placeholder={ui.auth.adminModePasswordPlaceholder}
                className="pr-10"
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError(null);
                }}
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label={ui.auth.showPassword}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {showPassword ? (
                  <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
            </div>
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" disabled={submitting} onClick={handleClose}>
              {ui.common.cancel}
            </Button>
            <Button type="submit" disabled={submitting || password.length === 0}>
              {submitting ? ui.auth.adminModeEnabling : ui.auth.adminModeEnableSubmit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
