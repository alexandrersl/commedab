import type { Icon, IconWeight } from 'phosphor-react-native';
import { Archive } from 'phosphor-react-native/src/icons/Archive';
import { Baby } from 'phosphor-react-native/src/icons/Baby';
import { Basket } from 'phosphor-react-native/src/icons/Basket';
import { Bread } from 'phosphor-react-native/src/icons/Bread';
import { CaretDown } from 'phosphor-react-native/src/icons/CaretDown';
import { CaretLeft } from 'phosphor-react-native/src/icons/CaretLeft';
import { CaretRight } from 'phosphor-react-native/src/icons/CaretRight';
import { CaretUp } from 'phosphor-react-native/src/icons/CaretUp';
import { Carrot } from 'phosphor-react-native/src/icons/Carrot';
import { Check } from 'phosphor-react-native/src/icons/Check';
import { Cheese } from 'phosphor-react-native/src/icons/Cheese';
import { ChefHat } from 'phosphor-react-native/src/icons/ChefHat';
import { Cookie } from 'phosphor-react-native/src/icons/Cookie';
import { Cow } from 'phosphor-react-native/src/icons/Cow';
import { DotsSixVertical } from 'phosphor-react-native/src/icons/DotsSixVertical';
import { DotsThreeCircle } from 'phosphor-react-native/src/icons/DotsThreeCircle';
import { EnvelopeSimple } from 'phosphor-react-native/src/icons/EnvelopeSimple';
import { Grains } from 'phosphor-react-native/src/icons/Grains';
import { HandSoap } from 'phosphor-react-native/src/icons/HandSoap';
import { ListChecks } from 'phosphor-react-native/src/icons/ListChecks';
import { MagnifyingGlass } from 'phosphor-react-native/src/icons/MagnifyingGlass';
import { Minus } from 'phosphor-react-native/src/icons/Minus';
import { Plus } from 'phosphor-react-native/src/icons/Plus';
import { Sliders } from 'phosphor-react-native/src/icons/Sliders';
import { Snowflake } from 'phosphor-react-native/src/icons/Snowflake';
import { SprayBottle } from 'phosphor-react-native/src/icons/SprayBottle';
import { WifiSlash } from 'phosphor-react-native/src/icons/WifiSlash';
import { Wine } from 'phosphor-react-native/src/icons/Wine';
import { X } from 'phosphor-react-native/src/icons/X';
import { size as sizes, useTheme, type ColorName } from '../theme';

/** Icône de chaque rayon par défaut, par sa clé (specs techniques 11.2) ; nul : « À classer ». */
const CATEGORY_ICONS: Record<string, Icon> = {
  'hygiene-beaute': HandSoap,
  'bebe-animaux': Baby,
  'entretien-maison': SprayBottle,
  'fruits-legumes': Carrot,
  boulangerie: Bread,
  'epicerie-salee': Grains,
  'epicerie-sucree': Cookie,
  boissons: Wine,
  cremerie: Cheese,
  'viande-poisson-traiteur': Cow,
  surgeles: Snowflake,
};

/** Icône Phosphor en couleur de jeton ; *regular* sauf mention (11.2). */
export function Glyph({
  icon: Component,
  color = 'ink',
  size = sizes.icon,
  weight = 'regular',
}: {
  icon: Icon;
  color?: ColorName;
  size?: number;
  weight?: IconWeight;
}) {
  const { colors } = useTheme();
  return <Component color={colors[color]} size={size} weight={weight} />;
}

export function CategoryIcon({
  categoryKey,
  color = 'ink-muted',
  size = sizes['icon-xs'],
}: {
  categoryKey: string | null;
  color?: ColorName;
  size?: number;
}) {
  const icon = (categoryKey === null ? undefined : CATEGORY_ICONS[categoryKey]) ?? DotsThreeCircle;
  return <Glyph icon={icon} color={color} size={size} />;
}

// Le jeu fermé des icônes (specs techniques 11.2), une par fichier du paquet : importer
// `phosphor-react-native` lui-même embarquerait ses 1 500 icônes dans le bundle web.
export {
  Archive,
  Baby,
  Basket,
  Bread,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  Carrot,
  Check,
  Cheese,
  ChefHat,
  Cookie,
  Cow,
  DotsSixVertical,
  DotsThreeCircle,
  EnvelopeSimple,
  Grains,
  HandSoap,
  ListChecks,
  MagnifyingGlass,
  Minus,
  Plus,
  Sliders,
  Snowflake,
  SprayBottle,
  WifiSlash,
  Wine,
  X,
};
export type { Icon, IconWeight };
