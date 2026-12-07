'use client';

import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from 'lucide-react';

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = 'system' } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps['theme']}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          // Лестница z шелла: контент 0–40 · слайдеры 50 · служебная колонка
          // 60 · оверлей-порталы и тосты 70 (вердикт 14.09.2026: меню профиля
          // просвечивало аватарками колонки).
          zIndex: 70,
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: 'cn-toast',
          // Действие тоста («Отменить», #1092) — тихая ghost-кнопка канона, не
          // инвертированная плашка sonner по умолчанию (важность — sonner задаёт
          // фон атрибутным селектором сильнее класса).
          actionButton:
            'h-[1.8rem]! rounded-md! bg-transparent! px-2.5! text-[13px]! font-medium! text-foreground! transition-colors hover:bg-accent!',
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
