import { useNavigate, useParams } from '@tanstack/react-router';
import { ErrorCode, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { ApiError } from '../../../shared/api-client.js';
import { useAcceptInvitation, useInvitationInfo } from '../api/invitation-public-api.js';
import { PublicTokenShell } from '../components/public-token-shell.js';
import { TokenPasswordForm } from '../components/token-password-form.js';

/** Проверяет временную сетевую или серверную ошибку загрузки токена (W9-16). */
function isTransientTokenError(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

/** Публичная страница принятия приглашения (#101, W9-16): `/invite/<token>`. */
export function InviteAcceptPage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const navigate = useNavigate();
  const info = useInvitationInfo(token);
  const accept = useAcceptInvitation(token);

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
    const transient = info.isError && !used && !rateLimited && isTransientTokenError(info.error);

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

    return (
      <PublicTokenShell>
        <div className="flex flex-col gap-4 text-center">
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-foreground">
              {used ? ui.employees.invitePageUsed : ui.employees.invitePageInvalid}
            </h1>
            <p className="text-sm text-muted-foreground">
              {used ? ui.employees.invitePageUsedHint : ui.employees.invitePageInvalidHint}
            </p>
          </div>
          {used ? (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => void navigate({ to: '/login' })}
            >
              {ui.auth.forgotPasswordBackToLogin}
            </Button>
          ) : null}
        </div>
      </PublicTokenShell>
    );
  }

  return (
    <PublicTokenShell>
      <TokenPasswordForm
        key={token}
        info={info.data}
        mode="invite"
        onAccept={(body) => accept.mutateAsync(body)}
      />
    </PublicTokenShell>
  );
}
