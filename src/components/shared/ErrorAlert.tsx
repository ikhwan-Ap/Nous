// ErrorAlert - Error display component
// Used by: All pages for error states

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertCircle, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ErrorAlertProps {
  title?: string;
  message: string;
  onDismiss?: () => void;
  className?: string;
}

export function ErrorAlert({
  title = 'Error',
  message,
  onDismiss,
  className,
}: ErrorAlertProps) {
  return (
    <Alert variant="destructive" className={cn('relative', className)}>
      <AlertCircle className="h-4 w-4" />
      <AlertTitle className="pr-6">{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
      {onDismiss && (
        <button
          onClick={onDismiss}
          className="absolute top-2 right-2 text-red-600 hover:text-red-800"
          aria-label="Tutup error"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </Alert>
  );
}

// UnauthorizedAlert - Special case for auth errors
export function UnauthorizedAlert({ onRetry }: { onRetry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <AlertTitle>Tidak Terotorisasi</AlertTitle>
      <AlertDescription>
        Token API diperlukan. Klik tombol Key di header untuk set token.
        {onRetry && (
          <button
            onClick={onRetry}
            className="ml-2 underline font-medium hover:text-red-800"
          >
            Coba lagi
          </button>
        )}
      </AlertDescription>
    </Alert>
  );
}
