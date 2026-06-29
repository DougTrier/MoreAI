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
  'ide_tool_mode',
  'tool_calling_status',
  'tool_calling_notes',
  'capability_source_url',
  'capability_verified_at',
  'capability_matrix',
  'deprecation_status',
];

const requiredCapabilityKeys = [
  'chat',
  'code_chat',
  'document_chat',
  'native_tool_calling',
  'printed_tool_fallback',
  'vision',
  'image_generation',
  'video_generation',
  'music_generation',
];

const assertCapabilityMatrix = (matrix, label) => {
  assert.ok(matrix && typeof matrix === 'object' && !Array.isArray(matrix), `${label} needs capability_matrix`);
  for (const key of requiredCapabilityKeys) {
    assert.ok(matrix[key], `${label} capability_matrix needs ${key}`);
    assert.ok(matrix[key].status, `${label}.${key} needs status`);
    assert.ok(matrix[key].confidence, `${label}.${key} needs confidence`);
  }
};

for (const category of ['Chat Models', 'Document Creation', 'Code Creation', 'Image Generation', 'Video Generation', 'Music Generation']) {
  assert.ok(manifest.defaults_by_category[category], `missing default manifest metadata for ${category}`);
  for (const field of requiredMeta) {
    assert.notStrictEqual(
      manifest.defaults_by_category[category][field],
      undefined,
      `default ${category} must include ${field}`,
    );
  }
  assertCapabilityMatrix(manifest.defaults_by_category[category].capability_matrix, `default ${category}`);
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
  assert.ok(model.creator, `${model.id} needs creator for the Local Model Registry`);
  assert.ok(model.model_family, `${model.id} needs model_family for the Local Model Registry`);
  assert.ok(model.registry_summary, `${model.id} needs registry_summary`);
  assert.ok(model.ide_tool_mode, `${model.id} needs ide_tool_mode`);
  assert.ok(model.tool_calling_status, `${model.id} needs tool_calling_status`);
  assert.ok(model.capability_source_url, `${model.id} needs capability_source_url`);
  assert.ok(model.capability_verified_at, `${model.id} needs capability_verified_at`);
  assertCapabilityMatrix(model.capability_matrix, model.id);
  assert.ok(model.license_notes, `${model.id} needs license_notes`);
}

const byId = new Map(manifest.models.map((model) => [model.id, model]));
assert.equal(
  byId.get('qwen2.5-coder-7b').ide_tool_mode,
  'printed_tool_fallback',
  'Qwen Coder must not be recommended as native IDE tool mode until More AI proves it',
);
assert.equal(
  byId.get('qwen2.5-coder-7b').capability_matrix.native_tool_calling.status,
  'source_reported',
  'Qwen Coder must keep upstream tool support separate from More AI runtime verification',
);
assert.equal(
  byId.get('deepseek-coder-v2-16b').capability_matrix.printed_tool_fallback.status,
  'supported',
  'DeepSeek Coder V2 should remain visible as fallback-capable for IDE work',
);
assert.equal(
  byId.get('granite4.1-8b').tool_calling_status,
  'more_ai_tested',
  'Granite 4.1 8B must be surfaced as the tested local IDE Agent recommendation',
);
assert.equal(
  byId.get('granite4.1-8b').capability_matrix.native_tool_calling.confidence,
  'more_ai_tested',
  'Granite 4.1 8B native tool calling must carry More AI tested confidence',
);
assert.equal(
  byId.get('flux1-schnell').capability_matrix.image_generation.status,
  'supported',
  'FLUX.1 Schnell must remain classified as image generation',
);
assert.equal(
  byId.get('cogvideox-5b').capability_matrix.video_generation.status,
  'supported',
  'CogVideoX must remain classified as video generation',
);
assert.equal(
  byId.get('wan2.2-ti2v-5b').capability_matrix.video_generation.status,
  'supported',
  'Wan 2.2 TI2V 5B must be classified as the modern beginner video recommendation',
);
assert.equal(
  byId.get('musicgen-small').capability_matrix.music_generation.status,
  'supported',
  'MusicGen must remain classified as music generation',
);

const tauriConf = read('src-tauri/tauri.conf.json');
assert.match(tauriConf, /model_manifest\.fallback\.json/, 'Tauri config must bundle the fallback manifest');

const releaseScript = read('scripts/build-release.ps1');
assert.match(releaseScript, /model_manifest\.fallback\.json/, 'release build must include the fallback manifest');

const beginnerSeedMigration = read('src-tauri/migrations/0318_seed_beginner_local_model_recommendations.sql');
assert.match(beginnerSeedMigration, /granite4\.1-8b/, 'beginner seed migration must insert Granite 4.1 8B');
assert.match(beginnerSeedMigration, /wan2\.2-ti2v-5b/, 'beginner seed migration must insert Wan 2.2 TI2V 5B');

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
assert.match(rust, /CapabilityEvidence/, 'catalogue backend must return capability evidence');
assert.match(rust, /capability_matrix/, 'catalogue backend must enrich per-mode capability evidence');
assert.match(rust, /ide_tool_mode/, 'catalogue backend must expose IDE tool mode');
assert.match(rust, /tool_calling_status/, 'catalogue backend must expose tool-calling status');
assert.match(rust, /creator/, 'catalogue backend must expose model creator');
assert.match(rust, /release_date/, 'catalogue backend must expose model release date');
assert.match(rust, /deprecation_status/, 'catalogue backend must enrich deprecation status');
assert.match(rust, /NOT IN \('deprecated', 'sunset'\)/, 'deprecated models must not be silently recommended');

const profiler = read('src-tauri/src/commands/model_profiler.rs');
assert.match(profiler, /qwen2\.5-coder/, 'model profiler must explicitly avoid treating Qwen Coder as native tool-verified');
assert.match(profiler, /deepseek-coder-v2/, 'model profiler must explicitly route DeepSeek Coder V2 through verified/fallback paths, not generic native tools');
assert.match(profiler, /mistral-nemo/, 'model profiler native-tool allowlist must name exact source-reported local families');

const lib = read('src-tauri/src/lib.rs');
assert.match(lib, /commands::catalogue::refresh_curated_model_manifest/, 'manifest refresh command must be registered');

const settings = read('src/components/SettingsWorkspace.tsx');
assert.match(settings, /runtime_target: string/, 'Settings CatalogueModel must include runtime target');
assert.match(settings, /capability_tags: string\[\]/, 'Settings CatalogueModel must include capability tags');
assert.match(settings, /input_modalities: string\[\]/, 'Settings CatalogueModel must include input modalities');
assert.match(settings, /download_size_bytes: number \| null/, 'Settings CatalogueModel must include download size');
assert.match(settings, /capability_matrix: Record/, 'Settings CatalogueModel must include capability matrix');
assert.match(settings, /creator: string \| null/, 'Settings CatalogueModel must include creator');
assert.match(settings, /release_date: string \| null/, 'Settings CatalogueModel must include release date');
assert.match(settings, /data-testid="catalogue-model-metadata"/, 'Settings UI must show manifest metadata');
assert.match(settings, /data-testid="local-model-capability-matrix"/, 'Settings UI must show Local Model Registry capabilities');
assert.match(settings, /capabilityModeLabel/, 'Settings UI must label capability modes');
assert.match(settings, /local-registry-summary/, 'Settings UI must show registry summaries');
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

console.log('PASS: curated model manifest contract is bundled, enriched, visible, refreshable, capability-aware, and guarded against deprecated recommendations.');
