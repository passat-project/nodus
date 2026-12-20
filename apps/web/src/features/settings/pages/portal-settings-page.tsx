import { useSearch } from '@tanstack/react-router';
import { Permission, ui } from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';

import { assistantAvailableForModules } from '../../../shared/api/assistant-available.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { DesktopOnlyPlaceholder } from '../../../shared/ui/desktop-only-placeholder.js';
import { ModuleAccessMatrix } from '../../../shared/access/module-access-matrix.js';
import { AiSettingsSection } from '../components/ai-settings-section.js';
import { FileServersSection } from '../components/file-servers-section.js';
import { StorageSection } from '../components/storage-section.js';

/**
 * «Настройки портала» (#558, эпик #869): техническая страница из меню
 * «Настройки» левой рейки (маршрут `/settings`).
 *
 * Разделы — вкладки ТОПБАРА, а не список слева (вердикт владельца 16.11.2026:
 * «вкладки сверху с линиями графа», левое перечисление — не наш стиль и
 * отнимало ширину у матрицы прав): реестр навигации объявляет страницу как
 * модуль с `rail: false`, поэтому порядок рейки и «Скрытое» её не видят.
 * Без права `portal.settings.manage` — «Нет доступа» (сервер проверяет сам,
 * I8); вкладки топбара скрыты тем же правом.
 *
 * Каркас минимальный: #276 добавит остальные разделы, #871 — «Компанию».
 */
export function PortalSettingsPage() {
  const isMobile = useIsMobile();
  const search = useSearch({ strict: false }) as { tab?: string };
  // Возвращаем ссылку из стора без создания нового массива `[]` на каждом рендере (PERF-07).
  const canManage =
    useAuthStore((s) => s.user?.permissions)?.includes(Permission.PORTAL_SETTINGS_MANAGE) ?? false;
  const modules = useAuthStore((s) => s.user?.modules);
  const assistantEnabled = assistantAvailableForModules(modules);

  if (!canManage) {
    return (
      <div className="flex h-full items-center justify-center">
        <Empty>
          <EmptyTitle>{ui.portalSettings.noAccess}</EmptyTitle>
        </Empty>
      </div>
    );
  }

  if (isMobile) {
    return <DesktopOnlyPlaceholder sectionTitle={ui.nav.settings} />;
  }

  if (search.tab === 'access') return <ModuleAccessMatrix module="settings" />;
  // ИИ-агент (#894, W16-07): вкладка доступна только при включённом модуле `assistant` (I10).
  if (search.tab === 'ai') {
    if (!assistantEnabled) {
      return (
        <div className="flex h-full items-center justify-center">
          <Empty>
            <EmptyTitle>{ui.portalSettings.noAccess}</EmptyTitle>
          </Empty>
        </div>
      );
    }
    return <AiSettingsSection />;
  }
  // «Файловые серверы» (#558): белый список сетевых путей — редко используемая вкладка перед «Правами».
  if (search.tab === 'file-servers') return <FileServersSection />;
  // «Хранилище» (#1238, #1609): самая частая вкладка — открывается по умолчанию.
  return <StorageSection />;
}
