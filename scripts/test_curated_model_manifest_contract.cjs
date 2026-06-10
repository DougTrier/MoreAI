#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const manifestPath = path.join(root, 'src-tauri/resources/model_manifest.fallback.json');
assert.ok(fs.existsSync(manifestPath), 'bundled fallback manifest is missing');

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
assert.ok(manifest.version, 'manifest must include a version');
assert.ok(manifest.last_updated, 'manifest must include last_updated');
assert.ok(manifest.refresh_source_url, 'manifest must include a trusted refresh source URL');
assert.ok(manifest.defaults_by_category, 'manifest must include defaults_by_category');
assert.ok(Array.isArray(manifest.models) && manifest.models.length > 0, 'manifest must include model entries');

const requiredMeta = [
  'runtime_target',
  'capability_tags',
  'input_modalities',
  'output_modalities',
  'quality_tier',
  'best_for',
  'minimum_ram_mb',
  'recommended_ram_mb',
  'minimum_vram_mb',
  'recommended_vram_mb',
  'minimum_disk_gb',
  'requires_gpu',
  'cpu_supported',
  'license_notes',
  'last_verified_at',
  'deprecation_status',
];

for (const category of ['Chat Models', 'Image Generation', 'Video Generation', 'Music Generation']) {
  assert.ok(manifest.defaults_by_category[category], `missing default manifest metadata for ${category}`);
  for (const field of requiredMeta) {
    assert.notStrictEqual(
      manifest.defaults_by_category[category][field],
      undefined,
      `default ${category} must include ${field}`,
    );
  }
}

for (const model of manifest.models) {
  assert.ok(model.id, 'every manifest model needs an id');
  assert.ok(model.runtime_target, `${model.id} needs runtime_target`);
  assert.ok(model.source_url, `${model.id} needs source_url`);
  assert.ok(model.download_size_bytes > 0, `${model.id} needs download_size_bytes`);
  assert.ok(model.installed_size_bytes > 0, `${model.id} needs installed_size_bytes`);
  assert.ok(model.minimum_ram_mb > 0, `${model.id} needs minimum_ram_mb`);
  assert.ok(model.recommended_ram_mb > 0, `${model.id} needs recommended_ram_mb`);
  assert.ok(model.minimum_disk_gb > 0, `${model.id} needs minimum_disk_gb`);
  assert.ok(Array.isArray(model.best_for) && model.best_for.length > 0, `${model.id} needs best_for tags`);
  assert.ok(model.quality_tier, `${model.id} needs quality_tier`);
  assert.ok(model.license_notes, `${model.id} needs license_notes`);
}

const tauriConf = read('src-tauri/tauri.conf.json');
assert.match(tauriConf, /model_manifest\.fallback\.json/, 'Tauri config must bundle the fallback manifest');

const releaseScript = read('scripts/build-release.ps1');
assert.match(releaseScript, /model_manifest\.fallback\.json/, 'release build must include the fallback manifest');

const rust = read('src-tauri/src/commands/catalogue.rs');
assert.match(rust, /struct ManifestModelMeta/, 'catalogue backend must define manifest metadata');
assert.match(rust, /load_curated_model_manifest/, 'catalogue backend must load the curated manifest');
assert.match(rust, /refresh_curated_model_manifest/, 'catalogue backend must expose trusted manifest refresh');
assert.match(rust, /runtime_target/, 'catalogue backend must enrich runtime target');
assert.match(rust, /capability_tags/, 'catalogue backend must enrich capability tags');
assert.match(rust, /input_modalities/, 'catalogue backend must enrich input modalities');
assert.match(rust, /output_modalities/, 'catalogue backend must enrich output modalities');
assert.match(rust, /download_size_bytes/, 'catalogue backend must enrich download size');
assert.match(rust, /installed_size_bytes/, 'catalogue backend must enrich installed size');
assert.match(rust, /minimum_ram_mb/, 'catalogue backend must enrich RAM requirements');
assert.match(rust, /recommended_vram_mb/, 'catalogue backend must enrich VRAM requirements');
assert.match(rust, /source_url/, 'catalogue backend must enrich source URL');
assert.match(rust, /license_notes/, 'catalogue backend must enrich license notes');
assert.match(rust, /last_verified_at/, 'catalogue backend must enrich verification date');
assert.match(rust, /deprecation_status/, 'catalogue backend must enrich deprecation status');
assert.match(rust, /NOT IN \('deprecated', 'sunset'\)/, 'deprecated models must not be silently recommended');

const lib = read('src-tauri/src/lib.rs');
assert.match(lib, /commands::catalogue::refresh_curated_model_manifest/, 'manifest refresh command must be registered');

const settings = read('src/components/SettingsWorkspace.tsx');
assert.match(settings, /runtime_target: string/, 'Settings CatalogueModel must include runtime target');
assert.match(settings, /capability_tags: string\[\]/, 'Settings CatalogueModel must include capability tags');
assert.match(settings, /input_modalities: string\[\]/, 'Settings CatalogueModel must include input modalities');
assert.match(settings, /download_size_bytes: number \| null/, 'Settings CatalogueModel must include download size');
assert.match(settings, /data-testid="catalogue-model-metadata"/, 'Settings UI must show manifest metadata');
assert.match(settings, /data-testid="catalogue-hardware-fit"/, 'Settings UI must show selected model hardware fit');
assert.match(settings, /data-testid="catalogue-download-repair"/, 'Settings UI must offer download repair or retry actions');
assert.match(settings, /Retry Download/, 'Settings UI must offer failed download retry');
assert.match(settings, /Repair List/, 'Settings UI must offer catalogue repair refresh');
assert.match(settings, /catalogueFitKey/, 'Settings UI must cache hardware fit per selected model');
assert.match(settings, /refresh_curated_model_manifest/, 'Settings refresh must use the trusted manifest refresh command');
assert.match(settings, /Source/, 'Settings UI must expose source links');
assert.match(settings, /Verified/, 'Settings UI must expose verified date');

const pkg = JSON.parse(read('package.json'));
assert.equal(
  pkg.scripts['test:curated-model-manifest'],
  'node scripts/test_curated_model_manifest_contract.cjs',
  'package.json must expose test:curated-model-manifest',
);

console.log('PASS: curated model manifest contract is bundled, enriched, visible, refreshable, and guarded against deprecated recommendations.');
