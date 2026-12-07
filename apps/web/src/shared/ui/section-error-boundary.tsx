import { Component, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

interface SectionErrorBoundaryProps {
  children: ReactNode;
  /** Сброс ошибки при смене ключа контекста (например, id виджета или файла). */
  resetKey?: string | number;
  fallbackText?: string;
}

interface SectionErrorBoundaryState {
  hasError: boolean;
}

/**
 * Локальная граница ошибок React (OPS-06): изолирует падение отдельного
 * виджета Главной или тяжёлого просмотрщика, чтобы ошибка рендера не роняла
 * целиком всё приложение.
 */
export class SectionErrorBoundary extends Component<
  SectionErrorBoundaryProps,
  SectionErrorBoundaryState
> {
  override state: SectionErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): SectionErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidUpdate(prevProps: SectionErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="flex h-full min-h-24 flex-col items-start justify-center gap-2 p-3 text-xs text-muted-foreground">
        <span>{this.props.fallbackText ?? ui.home.dashboard.loadingError}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => this.setState({ hasError: false })}
        >
          <RefreshCw className="mr-1.5 size-3.5" strokeWidth={1.75} />
          <span className="leading-none pt-px">{ui.home.dashboard.retry}</span>
        </Button>
      </div>
    );
  }
}
