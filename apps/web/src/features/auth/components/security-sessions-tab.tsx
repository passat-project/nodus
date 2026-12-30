import { Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { useRef, useState } from 'react';
import { ui, type SessionInfo } from '@nodus/contracts';
import { Badge } from '@nodus/ui/components/badge';
import { Button } from '@nodus/ui/components/button';

import { useRevokeAuthSession } from '../api/auth-security-api.js';
import { formatSessionStartedAt, parseSessionDevice } from '../lib/session-device.js';

/** Сортирует сессии: текущая всегда первой, остальные — от самых свежих к старым. */
function sortSessions(sessions: readonly SessionInfo[]): SessionInfo[] {
  return [...sessions].sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

/**
 * Вкладка «Активные сессии» окна «Безопасность» (#2060):
 * показывает текущее устройство и все остальные активные входы сотрудника с
 * возможностью мгновенно завершить любую чужую сессию (`DELETE /auth/sessions/:id`).
 */
export function SecuritySessionsTab({
  sessions,
  isPending,
  isError,
  onRetry,
}: {
  sessions: readonly SessionInfo[];
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
}) {
  const revoke = useRevokeAuthSession();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  /** Синхронный замок от двойного клика до перерисовки `disabled` (#2060). */
  const revokingRef = useRef(false);

  const handleRevoke = (sessionId: string) => {
    if (revokingRef.current || revokingId !== null) return;
    revokingRef.current = true;
    setRevokingId(sessionId);
    revoke.mutate(sessionId, {
      onSettled: () => {
        revokingRef.current = false;
        setRevokingId(null);
      },
    });
  };

  if (isPending) {
    return (
      <div className="flex min-h-40 items-center justify-center text-sm text-muted-foreground">
        {ui.auth.securitySessionsLoading}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
        <p className="text-sm text-destructive">{ui.auth.securitySessionsLoadError}</p>
        <Button type="button" variant="ghost" onClick={onRetry}>
          <RefreshCw data-icon="inline-start" />
          {ui.auth.securitySessionsRetry}
        </Button>
      </div>
    );
  }

  const ordered = sortSessions(sessions);
  const hasOtherSessions = ordered.some((session) => !session.current);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex max-h-72 flex-col gap-2 overflow-x-hidden overflow-y-auto pr-0.5">
        {ordered.map((session) => {
          const device = parseSessionDevice(session.userAgent);
          const DeviceIcon = device.kind === 'mobile' ? Smartphone : Monitor;
          const isRevoking = revokingId === session.id;
          const ipLabel = session.ip?.trim() ?? '';

          return (
            <div
              key={session.id}
              data-testid={session.current ? 'session-row-current' : 'session-row-other'}
              className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                  <DeviceIcon className="size-[0.8rem]" strokeWidth={1.75} aria-hidden="true" />
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{device.title}</span>
                    {session.current ? (
                      <Badge variant="secondary">{ui.auth.securitySessionCurrentBadge}</Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                    <span>
                      {ui.auth.securitySessionStartedAt} {formatSessionStartedAt(session.createdAt)}
                    </span>
                    {ipLabel ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {ui.auth.securitySessionIpPrefix} {ipLabel}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>

              {!session.current ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={revokingId !== null}
                  className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => handleRevoke(session.id)}
                >
                  {isRevoking ? ui.auth.securitySessionRevoking : ui.auth.securitySessionRevoke}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>

      {!hasOtherSessions ? (
        <p className="text-xs text-muted-foreground">{ui.auth.securitySessionsOnlyCurrent}</p>
      ) : null}
    </div>
  );
}
