// @commedab/data — couche d'accès aux données.
// Dépôts par entité (requêtes réactives + commandes), schéma PowerSync, connecteur Supabase.
// Les écrans n'importent jamais PowerSync et n'écrivent jamais de SQL : tout passe par ici.
// Voir docs/specs-techniques.md, sections 2.9, 5 et 6.2.

export { openAppDatabase, type AppDatabase, type SyncStatus } from './app-database';
export {
  createData,
  type AccountServer,
  type Data,
  type DeletedProduct,
  type DeletedPurchase,
  type IngredientInput,
  type ProductChanges,
  type RecipeInput,
} from './data';
export type { Database, SqlContext } from './database';
export type { RejectedWrite } from './connector';
export type {
  CategoryRecord,
  IngredientRecord,
  ProductRecord,
  PurchaseRecord,
  RecipeRecord,
  SettingsRecord,
} from './records';
export type { Subscription } from './reads';
export { local as localDateTime } from './time';
export { runStorageCheck, type StorageCheckResult } from './diagnostic/storage-check';
