/**
 * The schema registry moved to src/database/schema-registry.ts so it ships in
 * the image the release step (src/database/migrate.ts) runs from. Re-exported
 * here so every db script keeps its import.
 */
export {
  redactDatabaseUrl,
  registerAllModels,
  resolveDatabaseUrl,
  type RegisteredModel,
} from '../../src/database/schema-registry';
