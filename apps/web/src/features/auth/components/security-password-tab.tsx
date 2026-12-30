import { useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ErrorCode,
  errorMessages,
  passwordRuleViolations,
  ui,
  type PasswordRule,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogFooter } from '@nodus/ui/components/dialog';
import { PasswordInput } from '@nodus/ui/components/password-input';
import { toast } from 'sonner';

import { ApiError } from '../../../shared/api-client.js';
import { changeAccountPassword } from '../api/auth-security-api.js';

/** Тексты нарушений политики паролей — общий порядок из contracts (#101, #2060). */
const PASSWORD_RULE_MESSAGES: Record<PasswordRule, string> = {
  'too-short': ui.employees.passwordTooShort,
  'too-long': ui.employees.passwordTooLong,
  lower: ui.employees.passwordNeedsLower,
  upper: ui.employees.passwordNeedsUpper,
  digit: ui.employees.passwordNeedsDigit,
  special: ui.employees.passwordNeedsSpecial,
};

/** Возвращает строку нарушений политики нового пароля или `null`, если пароль валиден. */
function validateNewPassword(password: string): string | null {
  const violations = passwordRuleViolations(password);
  if (violations.length === 0) return null;
  return violations.map((rule) => PASSWORD_RULE_MESSAGES[rule]).join(' · ');
}

/** Проверяет, отклонил ли сервер именно поле `newPassword` в `VALIDATION_FAILED`. */
function isNewPasswordValidationError(error: ApiError): boolean {
  if (error.code !== ErrorCode.VALIDATION_FAILED) return false;
  const issues = Array.isArray(error.details?.issues) ? error.details.issues : [];
  return issues.some(
    (issue) =>
      issue !== null &&
      typeof issue === 'object' &&
      (issue as { path?: unknown }).path === 'newPassword',
  );
}

/**
 * Вкладка «Смена пароля» окна «Безопасность» (#2060):
 * проверяет политику нового пароля до отправки, показывает адресные ошибки под
 * нужными полями и при успехе закрывает окно с тостом (остальные сессии
 * автоматически отзываются сервером).
 */
export function SecurityPasswordTab({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [oldPasswordError, setOldPasswordError] = useState<string | null>(null);
  const [newPasswordError, setNewPasswordError] = useState<string | null>(null);
  const [repeatPasswordError, setRepeatPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submittingRef = useRef(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || pending) return;
    setOldPasswordError(null);
    setNewPasswordError(null);
    setRepeatPasswordError(null);
    setFormError(null);

    if (newPassword === oldPassword) {
      setNewPasswordError(ui.auth.securityPasswordSameError);
      return;
    }
    const policyError = validateNewPassword(newPassword);
    if (policyError) {
      setNewPasswordError(policyError);
      return;
    }
    if (newPassword !== repeatPassword) {
      setRepeatPasswordError(ui.employees.passwordMismatch);
      return;
    }

    submittingRef.current = true;
    setPending(true);
    try {
      await changeAccountPassword({ oldPassword, newPassword }, qc);
      setOldPassword('');
      setNewPassword('');
      setRepeatPassword('');
      toast.success(ui.auth.securityPasswordChangedToast);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === ErrorCode.AUTH_INVALID_CREDENTIALS) {
          setOldPasswordError(ui.auth.adminModeInvalidPassword);
          return;
        }
        if (isNewPasswordValidationError(err)) {
          setNewPasswordError(ui.employees.passwordInvalid);
          return;
        }
        const known = errorMessages[err.code as ErrorCode];
        setFormError(known ?? ui.auth.fallbackError);
        return;
      }
      setFormError(ui.auth.fallbackError);
    } finally {
      submittingRef.current = false;
      setPending(false);
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3.5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="security-old-password" className="text-label text-muted-foreground">
          {ui.auth.securityCurrentPasswordLabel}
        </label>
        <PasswordInput
          id="security-old-password"
          autoComplete="current-password"
          value={oldPassword}
          disabled={pending}
          placeholder={ui.auth.securityCurrentPasswordPlaceholder}
          toggleLabel={ui.auth.showPassword}
          aria-invalid={oldPasswordError !== null}
          onChange={(event) => {
            setOldPassword(event.target.value);
            if (oldPasswordError) setOldPasswordError(null);
            if (formError) setFormError(null);
          }}
        />
        {oldPasswordError ? (
          <p role="alert" className="text-xs text-destructive">
            {oldPasswordError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="security-new-password" className="text-label text-muted-foreground">
          {ui.auth.securityNewPasswordLabel}
        </label>
        <PasswordInput
          id="security-new-password"
          autoComplete="new-password"
          value={newPassword}
          disabled={pending}
          placeholder={ui.auth.securityNewPasswordPlaceholder}
          toggleLabel={ui.auth.showPassword}
          aria-invalid={newPasswordError !== null}
          onChange={(event) => {
            setNewPassword(event.target.value);
            if (newPasswordError) setNewPasswordError(null);
            if (formError) setFormError(null);
          }}
        />
        {newPasswordError ? (
          <p role="alert" className="text-xs text-destructive">
            {newPasswordError}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{ui.auth.securityPasswordHint}</p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="security-repeat-password" className="text-label text-muted-foreground">
          {ui.auth.securityRepeatPasswordLabel}
        </label>
        <PasswordInput
          id="security-repeat-password"
          autoComplete="new-password"
          value={repeatPassword}
          disabled={pending}
          placeholder={ui.auth.securityRepeatPasswordPlaceholder}
          toggleLabel={ui.auth.showPassword}
          aria-invalid={repeatPasswordError !== null}
          onChange={(event) => {
            setRepeatPassword(event.target.value);
            if (repeatPasswordError) setRepeatPasswordError(null);
            if (formError) setFormError(null);
          }}
        />
        {repeatPasswordError ? (
          <p role="alert" className="text-xs text-destructive">
            {repeatPasswordError}
          </p>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">{ui.auth.securityPasswordOtherSessionsNote}</p>

      {formError ? (
        <p role="alert" className="text-xs text-destructive">
          {formError}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
          {ui.auth.securityClose}
        </Button>
        <Button
          type="submit"
          disabled={
            pending ||
            oldPassword.length === 0 ||
            newPassword.length === 0 ||
            repeatPassword.length === 0
          }
        >
          {pending ? ui.auth.securityPasswordSubmitting : ui.auth.securityPasswordSubmit}
        </Button>
      </DialogFooter>
    </form>
  );
}
