import { useNavigate, useParams } from '@tanstack/react-router';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useAuthCapabilities } from '../../../shared/api/auth-capabilities-api.js';
import { useAcceptPasswordReset, usePasswordResetInfo } from '../api/invitation-public-api.js';
import { PublicTokenShell } from '../components/public-token-shell.js';
import { TokenPasswordForm } from '../components/token-password-form.js';

/** Публичная страница сброса пароля (#101, #1486): `/reset/<token>`.
 *  На просроченной/использованной ссылке при включённой системной почте
 *  показывает кнопку «Запросить новую ссылку» и ссылку «Вернуться ко входу» (В3). */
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
    const canSelfReset = capabilities.data?.passwordResetByEmail === true;
    return (
      <PublicTokenShell>
        <div className="flex flex-col gap-4 text-center">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-foreground">
              {ui.employees.resetPageInvalid}
            </h1>
            <p className="text-sm text-muted-foreground">
              {canSelfReset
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
        info={info.data}
        mode="reset"
        onAccept={(body) => accept.mutateAsync(body)}
      />
    </PublicTokenShell>
  );
}
