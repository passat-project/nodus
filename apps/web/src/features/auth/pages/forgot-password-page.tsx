import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MailCheck } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { ErrorCode, requestPasswordResetSchema, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Field, FieldLabel } from '@nodus/ui/components/field';
import { Input } from '@nodus/ui/components/input';

import { PublicAuthShell } from '../../../app/shell/public-auth-shell.js';
import {
  consumeForgotPasswordPrefill,
  useAuthCapabilities,
  useRequestPasswordReset,
} from '../../../shared/api/auth-capabilities-api.js';
import { ApiError } from '../../../shared/api-client.js';

/** Клиентский cooldown кнопки «Отправить повторно» (синхронно с серверным 120 с, Р7). */
const RESEND_COOLDOWN_SECONDS = 120;

/**
 * Публичная страница самостоятельного сброса пароля (`/forgot-password`, #1486):
 * 1) загрузка `capabilities`; 2) ошибка загрузки + «Повторить»; 3) почта отключена;
 * 4) форма ввода рабочей почты; 5) нейтральный экран подтверждения (анти-enumeration)
 * с фокусом на заголовке и обратным отсчётом повторной отправки.
 */
export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const capabilities = useAuthCapabilities();
  const requestReset = useRequestPasswordReset();
  const [email, setEmail] = useState(() => consumeForgotPasswordPrefill());
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cooldownEndsAt, setCooldownEndsAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const sentHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const cooldown =
    cooldownEndsAt === null ? 0 : Math.max(0, Math.ceil((cooldownEndsAt - nowMs) / 1_000));

  // Один интервал на весь период cooldown; счёт идёт от дедлайна, поэтому троттлинг фоновой вкладки не сбивает таймер.
  useEffect(() => {
    if (cooldownEndsAt === null) return;
    const sync = () => {
      const current = Date.now();
      if (current >= cooldownEndsAt) {
        setCooldownEndsAt(null);
      } else {
        setNowMs(current);
      }
    };
    const timer = window.setInterval(sync, 1_000);
    return () => window.clearInterval(timer);
  }, [cooldownEndsAt]);

  // Перевод фокуса на заголовок подтверждения (a11y, SaaS UX best practice).
  useEffect(() => {
    if (submittedEmail !== null) {
      sentHeadingRef.current?.focus();
    }
  }, [submittedEmail]);

  function backToLogin(): void {
    void navigate({ to: '/login' });
  }

  function mapRequestError(err: unknown): string {
    if (err instanceof ApiError) {
      if (err.code === ErrorCode.RATE_LIMITED) return ui.auth.forgotPasswordRateLimited;
      if (err.code === ErrorCode.MAIL_NOT_CONFIGURED) return ui.auth.forgotPasswordDisabledHint;
      if (err.code === ErrorCode.VALIDATION_FAILED) return ui.auth.forgotPasswordInvalidEmail;
    }
    return ui.auth.forgotPasswordRequestError;
  }

  async function sendFor(rawEmail: string): Promise<void> {
    setError(null);
    const parsed = requestPasswordResetSchema.safeParse({ email: rawEmail });
    if (!parsed.success) {
      setError(ui.auth.forgotPasswordInvalidEmail);
      return;
    }
    try {
      await requestReset.mutateAsync(parsed.data);
      const startedAt = Date.now();
      setSubmittedEmail(parsed.data.email);
      setNowMs(startedAt);
      setCooldownEndsAt(startedAt + RESEND_COOLDOWN_SECONDS * 1_000);
    } catch (err) {
      setError(mapRequestError(err));
    }
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    void sendFor(email);
  }

  if (capabilities.isPending) {
    return (
      <PublicAuthShell>
        <p className="text-center text-sm text-muted-foreground">{ui.common.loading}</p>
      </PublicAuthShell>
    );
  }

  if (capabilities.isError && !capabilities.data) {
    return (
      <PublicAuthShell>
        <div className="flex flex-col gap-4 text-center">
          <p role="alert" className="text-sm text-destructive">
            {ui.auth.forgotPasswordLoadError}
          </p>
          <div className="flex flex-col gap-2">
            <Button type="button" className="w-full" onClick={() => void capabilities.refetch()}>
              {ui.auth.forgotPasswordRetry}
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={backToLogin}>
              {ui.auth.forgotPasswordBackToLogin}
            </Button>
          </div>
        </div>
      </PublicAuthShell>
    );
  }

  if (capabilities.data?.passwordResetByEmail === false) {
    return (
      <PublicAuthShell>
        <div className="flex flex-col gap-4 text-center">
          <h1 className="text-lg font-semibold text-foreground">{ui.auth.forgotPasswordTitle}</h1>
          <p role="status" className="text-sm text-muted-foreground">
            {ui.auth.forgotPasswordDisabledHint}
          </p>
          <Button type="button" variant="ghost" className="w-full" onClick={backToLogin}>
            {ui.auth.forgotPasswordBackToLogin}
          </Button>
        </div>
      </PublicAuthShell>
    );
  }

  if (submittedEmail !== null) {
    return (
      <PublicAuthShell>
        <div className="flex flex-col gap-4 text-center">
          <div className="mx-auto flex size-10 items-center justify-center rounded-lg border border-success/25 bg-success-soft text-success">
            <MailCheck className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h1
              ref={sentHeadingRef}
              tabIndex={-1}
              className="text-lg font-semibold text-foreground outline-none"
            >
              {ui.auth.forgotPasswordSentTitle}
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {ui.auth.forgotPasswordSentBodyPrefix}{' '}
              <span className="font-medium break-words text-foreground">{submittedEmail}</span>{' '}
              {ui.auth.forgotPasswordSentBodySuffix}
            </p>
            <p className="text-xs text-muted-foreground">{ui.auth.forgotPasswordSentSpamHint}</p>
          </div>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <div className="flex flex-col gap-2 pt-1">
            <Button type="button" className="w-full" onClick={backToLogin}>
              {ui.auth.forgotPasswordBackToLogin}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full tabular-nums"
              disabled={cooldown > 0 || requestReset.isPending}
              onClick={() => void sendFor(submittedEmail)}
            >
              {cooldown > 0
                ? `${ui.auth.forgotPasswordResendWaitPrefix} ${cooldown} ${ui.auth.forgotPasswordResendWaitUnit}`
                : ui.auth.forgotPasswordResend}
            </Button>
          </div>
        </div>
      </PublicAuthShell>
    );
  }

  return (
    <PublicAuthShell>
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="space-y-1 text-center">
          <h1 className="text-lg font-semibold text-foreground">{ui.auth.forgotPasswordTitle}</h1>
          <p className="text-sm text-muted-foreground">{ui.auth.forgotPasswordLead}</p>
        </div>

        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor="forgot-email">{ui.auth.email}</FieldLabel>
          <Input
            id="forgot-email"
            type="email"
            required
            spellCheck={false}
            autoComplete="email"
            placeholder={ui.auth.forgotPasswordEmailPlaceholder}
            aria-invalid={error ? true : undefined}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
          />
        </Field>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-col gap-2 pt-1">
          <Button type="submit" className="w-full" disabled={requestReset.isPending}>
            {requestReset.isPending
              ? ui.auth.forgotPasswordSubmitting
              : ui.auth.forgotPasswordSubmit}
          </Button>
          <Button type="button" variant="ghost" className="w-full" onClick={backToLogin}>
            {ui.auth.forgotPasswordBackToLogin}
          </Button>
        </div>
      </form>
    </PublicAuthShell>
  );
}
