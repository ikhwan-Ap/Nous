import { Component, type ReactNode } from 'react';
import { ErrorAlert } from '@/components/shared/ErrorAlert';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      const message = this.state.error?.message || 'An unexpected render error occurred.';
      return <ErrorAlert title="Something went wrong" message={message} />;
    }
    return this.props.children;
  }
}
