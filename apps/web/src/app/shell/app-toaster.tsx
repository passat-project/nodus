import { useEffect } from 'react';
import { toast, useSonner } from 'sonner';
import { Toaster } from '@nodus/ui/components/sonner';

/** Параметры хоста уведомлений `AppToaster`. */
export interface AppToasterProps {
  /** Текущая тема приложения (`light` / `dark` / `system`). */
  theme: 'light' | 'dark' | 'system';
  /** Признак мобильного экрана (`< 768px`, вне Tauri). */
  isMobile: boolean;
}

/**
 * Скрывает на мобильном экране пассивные зелёные подтверждения (`toast.success` без `action`):
 * результат действия на телефоне виден сразу по интерфейсу, а всплывающие зелёные плашки
 * создают шум и занимают слот `visibleToasts={1}` (#1283).
 * Ошибки (`error`), предупреждения (`warning`), системные подсказки (`info` / `default`)
 * и тосты с кнопкой «Отменить» (`action`) остаются видимыми сверху.
 */
function MobileToastFilter() {
  const { toasts } = useSonner();

  useEffect(() => {
    for (const item of toasts) {
      if (item.type === 'success' && !item.action) {
        toast.dismiss(item.id);
      }
    }
  }, [toasts]);

  return null;
}

/**
 * Единый хост системных тостов приложения (#1283):
 * - на десктопе (`≥ 768px` и Tauri) — штатный `Toaster` в правом нижнем углу;
 * - на телефоне (`< 768px`) — только компактная плашка сверху под статусбаром (`top-center`),
 *   максимум 1 штука за раз, без перекрытия нижней панели, фильтров, таймера и FAB `+`,
 *   с автоматическим подавлением лишних зелёных `toast.success` без `action`.
 */
export function AppToaster({ theme, isMobile }: AppToasterProps) {
  if (!isMobile) {
    return <Toaster richColors theme={theme} style={{ zIndex: 95 }} />;
  }

  return (
    <>
      <MobileToastFilter />
      <Toaster
        richColors
        theme={theme}
        style={{ zIndex: 95 }}
        position="top-center"
        visibleToasts={1}
        duration={3000}
        mobileOffset={{
          top: 'calc(env(safe-area-inset-top, 0px) + 10px)',
          left: '12px',
          right: '12px',
        }}
        swipeDirections={['top', 'left', 'right']}
      />
    </>
  );
}
