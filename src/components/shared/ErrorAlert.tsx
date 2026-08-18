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

// ServiceUnavailableAlert - honest local-service failure state (no token entry)
export function ServiceUnavailableAlert({ onRetry }: { onRetry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertCircle className="h-4 w-4" />
      <AlertTitle>Nous service unavailable</AlertTitle>
      <AlertDescription>
        The local Nous service refused or could not answer this request. Its credentials, when required, are configured by
        the operator on the service itself.
        {onRetry && (
          <button
            onClick={onRetry}
            className="ml-2 underline font-medium hover:text-red-800"
          >
            Retry
          </button>
        )}
      </AlertDescription>
    </Alert>
  );
}
