import { Component, type ReactNode } from 'react';
import { ErrorAlert } from '@/components/shared/ErrorAlert';

// Bounded, truthful UI-crash copy. Render exceptions are not backend failures:
// keep them out of the API failure mapper and never expose err.message/stack.
export const ERROR_BOUNDARY_MESSAGE = 'This page could not be rendered. Please reload the page to try again.';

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
      return <ErrorAlert title="Something went wrong" message={ERROR_BOUNDARY_MESSAGE} />;
    }
    return this.props.children;
  }
}
