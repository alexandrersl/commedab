import { View } from 'react-native';
import { size } from '../theme';
import { AddControl } from './add-control';
import { Glyph, X } from './icons';
import { ListRow } from './list-row';
import { Pressable } from './pressable';

/**
 * Une suggestion du moteur (components.md, SuggestionRow ; EF-2.2, EF-2.5, EF-2.6) : nom,
 * raison en une phrase, « Ajouter N » et une croix qui la refuse ; une fois ajoutée, le
 * stepper seul, à sa place jusqu'à la fermeture.
 */
export function SuggestionRow({
  name,
  reason,
  suggested,
  quantity,
  quantityLabel,
  onChange,
  onDecline,
  pending = false,
}: {
  name: string;
  reason: string;
  /** Packs proposés. */
  suggested: number;
  /** Packs sur la liste ; nul tant que la suggestion n'est pas ajoutée. */
  quantity: number | null;
  quantityLabel?: ((quantity: number) => string) | undefined;
  onChange: (next: number) => void;
  onDecline: () => void;
  pending?: boolean;
}) {
  return (
    <ListRow
      card={false}
      checkbox={false}
      name={name}
      subtitle={reason}
      accessory={
        <View className="flex-row items-center gap-1">
          <AddControl
            quantity={quantity}
            suggested={suggested}
            addLabel={suggested > 1 ? `Ajouter ${suggested}` : 'Ajouter'}
            quantityLabel={quantityLabel}
            onChange={onChange}
            pending={pending}
          />
          {quantity === null && (
            <Pressable
              small
              onPress={onDecline}
              accessibilityLabel={`Ne pas proposer ${name}`}
              className="min-h-control-sm min-w-control-sm items-center justify-center"
            >
              <Glyph icon={X} color="ink-muted" size={size['icon-sm']} />
            </Pressable>
          )}
        </View>
      }
    />
  );
}
