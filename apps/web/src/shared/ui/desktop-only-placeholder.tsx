import { Copy, MessageSquare, Monitor, Users } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

export interface DesktopOnlyPlaceholderProps {
  /** Заголовок раздела (показывается над пояснением). */
  sectionTitle?: string;
  /** Дополнительное пояснение вместо стандартного. */
  description?: string;
  /** Показывать кнопку быстрого перехода к списку сотрудников (для вкладки «Структура»). */
  showEmployeesLink?: boolean;
}

/**
 * Аккуратный мобильный экран-заглушка для десктопных конструкторов, матриц прав
 * и админских настроек (#1283): не ломает вёрстку, даёт скопировать ссылку на
 * компьютер или сразу вернуться к рабочим разделам.
 */
export function DesktopOnlyPlaceholder({
  sectionTitle,
  description = ui.mobile.desktopOnly.description,
  showEmployeesLink = false,
}: DesktopOnlyPlaceholderProps) {
  const navigate = useNavigate();

  /** Копирует текущий URL раздела в буфер обмена. */
  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success(ui.common.linkCopied);
    } catch {
      toast.error(ui.common.copyError);
    }
  };

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-border bg-muted text-muted-foreground">
        <Monitor className="size-7" strokeWidth={1.6} />
      </div>
      {sectionTitle ? (
        <p className="mb-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          {sectionTitle}
        </p>
      ) : null}
      <h2 className="max-w-xs text-lg font-semibold text-foreground">
        {ui.mobile.desktopOnly.title}
      </h2>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">{description}</p>
      <div className="mt-6 flex w-full max-w-xs flex-col gap-2.5">
        <Button
          type="button"
          variant="default"
          className="h-11 w-full gap-2"
          onClick={() => void handleCopyLink()}
        >
          <Copy className="size-4" />
          {ui.mobile.desktopOnly.copyLink}
        </Button>
        {showEmployeesLink ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full gap-2"
            onClick={() => void navigate({ to: '/company', search: {} })}
          >
            <Users className="size-4" />
            {ui.mobile.desktopOnly.goEmployees}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          className="h-11 w-full gap-2 text-muted-foreground"
          onClick={() => void navigate({ to: '/chat' })}
        >
          <MessageSquare className="size-4" />
          {ui.mobile.desktopOnly.goHome}
        </Button>
      </div>
    </div>
  );
}
