import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@nodus/ui/components/tabs';

import { useAuthSessions } from '../api/auth-security-api.js';
import { SecurityPasswordTab } from './security-password-tab.js';
import { SecuritySessionsTab } from './security-sessions-tab.js';

type SecurityTab = 'sessions' | 'password';

/**
 * Компактное окно «Безопасность» из меню профиля и мобильного меню (#2060):
 * объединяет управление активными сессиями (`GET`/`DELETE /auth/sessions`) и
 * самостоятельную смену пароля (`POST /auth/change-password`). Лениво подгружается
 * по клику, чтобы не увеличивать стартовый бандл SPA.
 */
export function AccountSecurityDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<SecurityTab>('sessions');
  const sessionsQuery = useAuthSessions(open);
  const sessions = sessionsQuery.data ?? [];

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setTab('sessions');
    }
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg" onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{ui.auth.securityDialogTitle}</DialogTitle>
          <DialogDescription>{ui.auth.securityDialogLead}</DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as SecurityTab)}
          className="flex flex-col gap-4"
        >
          <TabsList className="w-full">
            <TabsTrigger value="sessions">
              {ui.auth.securityTabSessions}
              {sessionsQuery.data ? (
                <CountBadge count={sessions.length} tone="muted" size="sm" />
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="password">{ui.auth.securityTabPassword}</TabsTrigger>
          </TabsList>

          <TabsContent value="sessions" className="flex flex-col gap-4">
            <SecuritySessionsTab
              sessions={sessions}
              isPending={sessionsQuery.isPending}
              isError={sessionsQuery.isError}
              onRetry={() => void sessionsQuery.refetch()}
            />
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => handleOpenChange(false)}>
                {ui.auth.securityClose}
              </Button>
            </DialogFooter>
          </TabsContent>

          <TabsContent value="password">
            <SecurityPasswordTab onClose={() => handleOpenChange(false)} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
