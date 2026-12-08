import { router } from 'expo-router';
import { View } from 'react-native';
import { Screen } from '../components/screen';
import { EmptyState } from '../components/states';

/** Adresse inconnue : on le dit et on ramène à la Liste (ou à la connexion, sans session). */
export default function NotFound() {
  return (
    <Screen>
      <View className="pt-6">
        <EmptyState
          title="Cette page n'existe pas"
          body="L'adresse a peut-être changé. Ta liste, elle, est toujours là."
          action={{ label: 'Retour à ma liste', onPress: () => router.replace('/') }}
        />
      </View>
    </Screen>
  );
}
