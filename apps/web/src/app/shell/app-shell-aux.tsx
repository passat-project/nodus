import { lazy, Suspense, useState } from 'react';

import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { useNotificationSummary } from '../../features/notifications/api/notifications-api.js';
import { useWhatsNewStore } from '../../features/whats-new/model/whats-new-store.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { useAppBadge } from '../../shared/lib/use-app-badge.js';

/** Панель ассистента (+ react-markdown) вынесена в ленивый чанк (#1431):
 *  монтируется при первом открытии и дальше остаётся живой в памяти вкладки. */
const LazyAssistantPanel = lazy(() =>
  import('../../features/assistant/components/assistant-panel.js').then((m) => ({
    default: m.AssistantPanel,
  })),
);

/** Хост ленивого ассистента: не грузит чанк до первого клика по кнопке/Ctrl+J. */
export function AssistantPanelHost() {
  const open = useAssistantStore((s) => s.open);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      {/* Ключ по пользователю полностью пересоздаёт панель и сбрасывает refs. */}
      <LazyAssistantPanel key={userId ?? 'anon'} />
    </Suspense>
  );
}

/** Листовой синхронизатор PWA-бейджа (#1431): вынесен из AppShell, чтобы
 *  обновление notificationSummary не перерисовывало целиком каркас и RightRail. */
export function AppBadgeSync() {
  const { data: notificationSummary } = useNotificationSummary();
  useAppBadge(notificationSummary?.attention ?? 0);
  return null;
}

/** Панель «Что нового» (#386) с историей releases/*.json (~200 КБ) вынесена в ленивый чанк:
 *  монтируется при первом открытии и дальше остаётся в памяти вкладки. */
const LazyWhatsNewPanel = lazy(() =>
  import('../../features/whats-new/components/whats-new-panel.js').then((m) => ({
    default: m.WhatsNewPanel,
  })),
);

/** Хост ленивой панели «Что нового»: не грузит историю выпусков в стартовый бандл SPA. */
export function WhatsNewPanelHost() {
  const open = useWhatsNewStore((s) => s.open);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <LazyWhatsNewPanel />
    </Suspense>
  );
}
