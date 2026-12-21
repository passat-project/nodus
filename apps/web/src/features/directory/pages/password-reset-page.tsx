import { useNavigate, useParams } from '@tanstack/react-router';
import { ErrorCode, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { ApiError } from '../../../shared/api-client.js';
import { useAuthCapabilities } from '../../../shared/api/auth-capabilities-api.js';
import { useAcceptPasswordReset, usePasswordResetInfo } from '../api/invitation-public-api.js';
import { PublicTokenShell } from '../components/public-token-shell.js';
import { TokenPasswordForm } from '../components/token-password-form.js';

/** Проверяет временную сетевую или серверную ошибку загрузки токена сброса (W9-16). */
function isTransientResetError(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

/** Публичная страница сброса пароля (#101, #1486, W9-16): `/reset/<token>`.
 *  Различает использованную ссылку, rate-limit, сетевые/5xx сбои и просроченный токен;
 *  при включённой системной почте предлагает запросить новую ссылку. */
export function PasswordResetPage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const info = usePasswordResetInfo(token);
  const accept = useAcceptPasswordReset(token);
  const capabilities = useAuthCapabilities();

  if (info.isLoading) {
    return (
      <PublicTokenShell>
        <p className="text-center text-sm text-muted-foreground">{ui.common.loading}</p>
      </PublicTokenShell>
    );
  }

  if (info.isError || !info.data) {
    const used =
      info.error instanceof ApiError && info.error.code === ErrorCode.INVITATION_ALREADY_USED;
    const rateLimited =
      info.error instanceof ApiError && info.error.code === ErrorCode.RATE_LIMITED;
    const transient = info.isError && !used && !rateLimited && isTransientResetError(info.error);

    if (rateLimited || transient) {
      return (
        <PublicTokenShell>
          <div className="flex flex-col gap-4 text-center">
            <h1 className="text-lg font-semibold text-foreground">
              {rateLimited ? ui.auth.forgotPasswordRateLimited : ui.common.loadError}
            </h1>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => void info.refetch()}
            >
              {ui.common.retry}
            </Button>
          </div>
        </PublicTokenShell>
      );
    }

    const canSelfReset = !used && capabilities.data?.passwordResetByEmail === true;
    return (
      <PublicTokenShell>
        <div className="flex flex-col gap-4 text-center">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-foreground">
              {used ? ui.employees.resetPageUsed : ui.employees.resetPageInvalid}
            </h1>
            <p className="text-sm text-muted-foreground">
              {used
                ? ui.employees.resetPageUsedHint
                : canSelfReset
                  ? ui.employees.resetPageInvalidHintSelf
                  : ui.employees.resetPageInvalidHint}
            </p>
          </div>
          <div className="flex flex-col gap-2">
            {canSelfReset ? (
              <Button
                type="button"
                className="w-full"
                onClick={() => void navigate({ to: '/forgot-password' })}
              >
                {ui.employees.resetPageRequestNew}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => void navigate({ to: '/login' })}
            >
              {ui.auth.forgotPasswordBackToLogin}
            </Button>
          </div>
        </div>
      </PublicTokenShell>
    );
  }

  return (
    <PublicTokenShell>
      <TokenPasswordForm
        key={token}
        info={info.data}
        mode="reset"
        onAccept={(body) => accept.mutateAsync(body)}
      />
    </PublicTokenShell>
  );
}
