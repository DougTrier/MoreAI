const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const catalogWorkspace = fs.readFileSync(
  path.join(root, 'src', 'components', 'CatalogWorkspace.tsx'),
  'utf8',
);
const openrouterCommands = fs.readFileSync(
  path.join(root, 'src-tauri', 'src', 'commands', 'openrouter.rs'),
  'utf8',
);
const providerSync = fs.readFileSync(
  path.join(root, 'src-tauri', 'src', 'commands', 'provider_sync.rs'),
  'utf8',
);
const apiCatalog = fs.readFileSync(
  path.join(root, 'src-tauri', 'src', 'api_catalog.rs'),
  'utf8',
);
const catalogCss = fs.readFileSync(
  path.join(root, 'src', 'components', 'CatalogWorkspace.css'),
  'utf8',
);
const modelTypes = fs.readFileSync(
  path.join(root, 'src', 'types', 'models.ts'),
  'utf8',
);
const pricingMigration = fs.readFileSync(
  path.join(root, 'src-tauri', 'migrations', '0307_pricing_provenance.sql'),
  'utf8',
);

assert.match(catalogWorkspace, /function fmtUsdPerMillion\(value: number \| null \| undefined\): string/);
assert.match(catalogWorkspace, /new Intl\.NumberFormat\('en-US'/);
assert.match(catalogWorkspace, /Number\.isFinite\(n\) && n >= 0/);
assert.match(catalogWorkspace, /function CostValue\(\{ value, model \}: \{ value: number \| null \| undefined; model\?: ModelRecord \}\)/);
assert.match(catalogWorkspace, /function OrCostValue\(\{ raw \}: \{ raw: string \| null \}\)/);
assert.match(catalogWorkspace, /catalog-price-extreme/);
assert.match(catalogWorkspace, /function pricingSourceLabel\(model: ModelRecord\): string/);
assert.match(catalogWorkspace, /function pricingIsStale\(model: ModelRecord\): boolean/);
assert.match(catalogWorkspace, /function PriceSourceBadge\(\{ model \}: \{ model: ModelRecord \}\)/);
assert.match(catalogWorkspace, /href=\{model\.pricing_source_url\}/);
assert.match(catalogWorkspace, /<SortableTh column="pricing"[^>]*>Price Source<\/SortableTh>/);
assert.match(catalogWorkspace, /sync_all_provider_models/);
assert.match(catalogWorkspace, /Unknown prices remain unknown/);
assert.match(catalogWorkspace, /data-testid="provider-key-availability"/);
assert.match(catalogWorkspace, /configuredProviderNames/);
assert.match(catalogWorkspace, /Removing a key disables that provider immediately/);
assert.match(catalogWorkspace, /Add OpenRouter for the broadest hosted model list/);
assert.match(catalogWorkspace, /The catalog can be browsed without a key/);
assert.match(catalogWorkspace, /usable when your OpenRouter key is configured/);
assert.match(catalogWorkspace, /compareNullableNumber\([^)]*dir: SortDir = 'asc'/s);
assert.match(catalogWorkspace, /if \(mySortCol === 'input' \|\| mySortCol === 'output' \|\| mySortCol === 'context' \|\|[\s\S]*mySortCol === 'reasoning'\) return cmp;/);
assert.match(catalogWorkspace, /if \(orSortCol === 'input' \|\| orSortCol === 'output' \|\| orSortCol === 'context'\) return cmp;/);
assert.ok(
  !catalogWorkspace.includes('toFixed(3)'),
  'Catalog pricing should render as normal currency, not three fixed decimals like $30.000.',
);
assert.match(
  catalogWorkspace,
  /<CostValue value=\{m\.input_cost_per_mtok\} model=\{m\} \/>/,
  'My Models input pricing should use shared pricing display.',
);
assert.match(
  catalogWorkspace,
  /<CostValue value=\{m\.output_cost_per_mtok\} model=\{m\} \/>/,
  'My Models output pricing should use shared pricing display.',
);
assert.match(catalogWorkspace, /modelStatusLabel\(m\)/);
assert.match(catalogWorkspace, /<PriceSourceBadge model=\{m\} \/>/);
assert.match(catalogCss, /catalog-price-source-live/);
assert.match(catalogCss, /catalog-price-source-official/);
assert.match(catalogCss, /catalog-price-source-stale/);
assert.match(catalogCss, /catalog-price-source-unknown/);
assert.match(catalogCss, /catalog-price-source-link/);
assert.match(catalogCss, /catalog-key-availability/);

assert.match(openrouterCommands, /input_per_tok\.map\(\|p\| p \* 1_000_000\.0\)/);
assert.match(openrouterCommands, /output_per_tok\.map\(\|p\| p \* 1_000_000\.0\)/);
assert.match(openrouterCommands, /fn parse_openrouter_price_per_token\(raw: &str\) -> Option<f64>/);
assert.match(openrouterCommands, /price\.is_finite\(\) && \*price >= 0\.0/);
assert.match(openrouterCommands, /pricing_source_kind = \?/);
assert.match(openrouterCommands, /marketplace_api/);
assert.match(openrouterCommands, /not_returned_by_openrouter_catalog/);
assert.match(openrouterCommands, /direct_key_openrouter/);
assert.match(openrouterCommands, /let or_enabled: i64 = if has_or_key \{ 1 \} else \{ 0 \}/);
assert.match(openrouterCommands, /endpoint_url LIKE '%openrouter\.ai%'/);

assert.match(providerSync, /input_cost_per_mtok = \?/);
assert.match(providerSync, /output_cost_per_mtok = \?/);
assert.ok(providerSync.includes('Provider model-list APIs'));
assert.ok(providerSync.includes('generally do not include pricing'));
assert.match(providerSync, /apply_known_pricing_bulk_force\(&\*state\.pool\)\.await/);
assert.match(providerSync, /not_returned_by_provider_model_list/);
assert.match(providerSync, /pricing_source_kind/);
assert.match(providerSync, /"openrouter" => "OpenRouter"/);
assert.match(providerSync, /"openrouter",/);
assert.match(providerSync, /openrouter_api_key/);
assert.match(providerSync, /direct_key_openrouter/);
assert.match(providerSync, /WHERE endpoint_url LIKE '%openrouter\.ai%'/);

assert.match(apiCatalog, /ensure_catalog_models_for_provider\(provider_type, pool\)\.await/);
assert.match(apiCatalog, /input_cost_per_mtok = \?/);
assert.match(apiCatalog, /output_cost_per_mtok = \?/);
assert.match(apiCatalog, /apply_known_pricing_bulk_force\(pool\)\.await/);
assert.match(apiCatalog, /pricing_source_kind/);
assert.match(apiCatalog, /pricing_confidence/);

const modelsCommands = fs.readFileSync(
  path.join(root, 'src-tauri', 'src', 'commands', 'models.rs'),
  'utf8',
);
assert.match(modelsCommands, /pub availability_status: String/);
assert.match(modelsCommands, /pub pricing_source_kind: String/);
assert.match(modelsCommands, /provider_pricing_url\(provider_type: &str\)/);
assert.match(modelsCommands, /m\.starts_with\("o1-pro"\)/);
assert.match(modelsCommands, /Some\(\(150\.00, 600\.00, 200_000, "premium", true\)\)/);
assert.match(modelsCommands, /model_name LIKE 'o1-pro%'/);
assert.match(modelsCommands, /model_name LIKE 'gpt-4-turbo%'/);
assert.match(modelsCommands, /model_name = 'gpt-4'/);
assert.match(modelsCommands, /model_name LIKE 'gpt-3\.5-turbo%'/);
assert.match(modelTypes, /pricing_source_kind\?: string/);
assert.match(modelTypes, /availability_status\?: 'available' \| 'deprecated'/);
assert.match(pricingMigration, /ALTER TABLE models ADD COLUMN pricing_source_kind/);
assert.match(pricingMigration, /ALTER TABLE models ADD COLUMN pricing_checked_at/);
assert.match(pricingMigration, /ALTER TABLE models ADD COLUMN pricing_confidence/);

console.log('Catalog pricing contract passed');
