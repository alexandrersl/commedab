import { Component, type ErrorInfo, type ReactNode } from 'react';
import { View } from 'react-native';
import { captureError } from '../monitoring';
import { EmptyState } from './states';

/**
 * Dernier filet de l'app : une erreur de rendu que rien n'a rattrapée laisse un écran qui le
 * dit et propose de réessayer, au lieu d'une page blanche. Elle part dans Sentry.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(error, info.componentStack);
    captureError(error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <View className="flex-1 justify-center bg-ground px-4">
        <EmptyState
          title="Quelque chose a cassé"
          body="Ça ne devrait pas arriver. Tes données sont toujours sur cet appareil."
          action={{ label: 'Réessayer', onPress: () => this.setState({ failed: false }) }}
        />
      </View>
    );
  }
}
