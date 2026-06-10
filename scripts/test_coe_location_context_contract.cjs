const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const sourcePath = path.join(libRoot, 'coeLocationContext.ts');
const appSource = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
const beeStripSource = fs.readFileSync(path.join(root, 'src', 'components', 'BeeStrip.tsx'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsWorkspace.tsx'), 'utf8');
const memorySource = fs.readFileSync(path.join(libRoot, 'coeSessionMemoryContract.ts'), 'utf8');
const consoleCaptureSource = fs.readFileSync(path.join(libRoot, 'consoleCapture.ts'), 'utf8');
const rustLocationSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'location_profile.rs'), 'utf8');
const rustSessionSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'coe_session.rs'), 'utf8');
const rustModSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'mod.rs'), 'utf8');
const rustLibSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const beeTemplatesSource = fs.readFileSync(path.join(root, 'src-tauri', 'resources', 'bee_templates.json'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadLocationContract() {
  const mod = { exports: {} };
  vm.runInNewContext(transpile(fs.readFileSync(sourcePath, 'utf8')), {
    module: mod,
    exports: mod.exports,
    require,
    console,
    Date,
    Intl,
  }, { filename: sourcePath });
  return mod.exports;
}

const {
  COE_LOCATION_CONTEXT_EVENT,
  buildLocationAnswer,
  buildLocationContextFromSavedProfile,
  buildManualLocationContext,
  canAssertExactLocation,
  chooseBestLocationContext,
  classifyLocationRequest,
  extractManualLocationOverride,
  locationConfidencePhrase,
  locationSourceRank,
  lookupAreaCode,
  lookupZip,
  normalizeLocationProfile,
  redactPreciseLocationText,
  resolvePlace,
  reverseGeocode,
  sanitizeLocationContextForMemory,
} = loadLocationContract();

assert.equal(COE_LOCATION_CONTEXT_EVENT, 'coe:location-context-changed');
assert.equal(classifyLocationRequest('What is my zip code?'), 'location:zip');
assert.equal(classifyLocationRequest('Where am I?'), 'location:current');
assert.equal(classifyLocationRequest('What is area code 585?'), 'location:area_code');
assert.equal(classifyLocationRequest('How do I spell zipcode?'), null, 'Spelling requests must not be stolen by location routing');

const saved = buildLocationContextFromSavedProfile({
  homeZip: '14454',
  city: 'Geneseo',
  state: 'ny',
  country: 'US',
  timezone: 'America/New_York',
  latitude: 42.7959,
  longitude: -77.8169,
  allowPreciseStorage: false,
  savedAt: '2026-06-06T12:00:00.000Z',
});
assert.ok(saved, 'Saved profile should produce a context');
assert.equal(saved.source, 'saved_profile');
assert.equal(saved.confidence, 'high');
assert.equal(saved.state, 'NY');
assert.equal(saved.country, 'US');
assert.equal(saved.zip, '14454');
assert.equal(saved.lat, 42.7959);
assert.equal(saved.lon, -77.8169);
assert.equal(canAssertExactLocation(saved), false, 'Saved ZIP is sensitive unless explicitly approved for precise storage');

const approvedSaved = buildLocationContextFromSavedProfile({
  homeZip: '14454',
  city: 'Geneseo',
  state: 'NY',
  country: 'US',
  timezone: 'America/New_York',
  latitude: 42.7959,
  longitude: -77.8169,
  allowPreciseStorage: true,
  savedAt: '2026-06-06T12:00:00.000Z',
});
assert.equal(canAssertExactLocation(approvedSaved), true);

const ipFallback = {
  source: 'ip_fallback',
  confidence: 'low',
  city: 'Rochester',
  state: 'NY',
  verifiedAt: '2026-06-06T12:00:00.000Z',
};
const manual = buildManualLocationContext('Chicago, IL');
assert.ok(manual);
assert.ok(locationSourceRank(saved) > locationSourceRank(ipFallback));
assert.equal(chooseBestLocationContext([saved, manual, ipFallback]).source, 'saved_profile');
assert.equal(chooseBestLocationContext([saved, manual, ipFallback], { manualOverride: true }).source, 'manual_query');
assert.equal(extractManualLocationOverride('what is the weather in Chicago, IL')?.source, 'manual_query');

const zipAnswer = buildLocationAnswer('What is my ZIP code?', [saved]);
assert.ok(zipAnswer.response.includes('14454'));
assert.ok(zipAnswer.response.includes('not from guessing'));
const unknownZip = buildLocationAnswer('What is my ZIP code?', []);
assert.ok(unknownZip.response.includes("I don't know your ZIP yet"));
const ipZip = buildLocationAnswer('What is my ZIP code?', [ipFallback]);
assert.ok(ipZip.response.includes('low-confidence city-level IP estimate'));
const osZip = buildLocationAnswer('What is my ZIP code?', [{
  source: 'os_geolocation',
  confidence: 'high',
  lat: 42.12345,
  lon: -77.12345,
  accuracyMeters: 30,
  verifiedAt: '2026-06-06T12:00:00.000Z',
  sessionOnly: true,
  userApprovedStorage: false,
}]);
assert.ok(osZip.response.includes('reverse-geocoding provider'));
assert.ok(locationConfidencePhrase(ipFallback).includes('low-confidence'));

const area = lookupAreaCode('585');
assert.equal(area.tool, 'geo.lookup_area_code');
assert.ok(area.summary.includes('commonly associated with'));
assert.ok(area.summary.includes('does not locate a person or device'));
assert.equal(lookupZip('14454').status, 'needs_provider');
assert.equal(resolvePlace('Chicago').status, 'needs_provider');
assert.equal(reverseGeocode({ lat: 42.12345, lon: -77.12345 }).status, 'needs_provider');

const redacted = redactPreciseLocationText('my home zip is 14454, lat: 42.12345 lon: -77.12345, 123 Main Street');
assert.ok(!redacted.includes('14454'));
assert.ok(!redacted.includes('42.12345'));
assert.ok(!redacted.includes('123 Main Street'));
assert.ok(redacted.includes('[redacted-zip]'));
assert.ok(redacted.includes('[redacted-location]'));
assert.ok(redacted.includes('[redacted-address]'));

const safeMemory = sanitizeLocationContextForMemory({
  source: 'os_geolocation',
  confidence: 'high',
  lat: 42.12345,
  lon: -77.12345,
  accuracyMeters: 30,
  city: 'Geneseo',
  state: 'NY',
  country: 'US',
  zip: '14454',
  timezone: 'America/New_York',
  verifiedAt: '2026-06-06T12:00:00.000Z',
  userApprovedStorage: false,
});
assert.equal(safeMemory.lat, undefined);
assert.equal(safeMemory.lon, undefined);
assert.equal(safeMemory.zip, undefined);
assert.equal(safeMemory.city, 'Geneseo');
assert.equal(safeMemory.country, 'US');

const normalizedProfile = normalizeLocationProfile({ homeZip: '14454-1234', city: ' Geneseo ', state: 'ny', country: 'United States', latitude: 42.7959, longitude: -77.8169, timezone: 'America/New_York', allowPreciseStorage: true });
assert.equal(normalizedProfile.state, 'NY');
assert.equal(normalizedProfile.country, 'US');
assert.equal(normalizedProfile.latitude, 42.7959);
assert.equal(normalizedProfile.longitude, -77.8169);

assert.ok(beeStripSource.includes('classifyLocationRequest'), 'BeeStrip must intercept location requests before shell/model fallback');
assert.ok(beeStripSource.includes("invoke<SavedLocationProfile | null>('get_location_profile'"), 'BeeStrip must read user AppData location profile');
assert.ok(beeStripSource.includes('requestPermissionedCurrentLocationContext'), 'BeeStrip must support one-time permissioned current location');
assert.ok(beeStripSource.includes("responseSource: 'location_context'"), 'BeeStrip must log deterministic location responses');
assert.ok(settingsSource.includes('data-testid="location-profile-panel"'), 'Settings must expose saved location profile controls');
assert.ok(settingsSource.includes('get_location_profile_storage_path'), 'Settings must expose the user data storage path');
assert.ok(settingsSource.includes('Windows user AppData folder'), 'Settings must tell users private location stays in user AppData');
assert.ok(settingsSource.includes('location-profile-coordinates'), 'Settings must show validated saved coordinates');
assert.ok(settingsSource.includes('Validate & Save Location'), 'Settings save action must validate the profile location');
assert.ok(settingsSource.includes('save_location_profile'), 'Settings must save through Rust, not project files');
assert.ok(!settingsSource.includes("localStorage.setItem('coe_location"), 'Location profile must not be stored in localStorage');
assert.ok(appSource.includes("'myprofile'"), 'App settings section type must allow My Profile navigation');

assert.ok(rustLocationSource.includes('app_data_dir()'), 'Rust location profile must use Tauri user app_data_dir');
assert.ok(rustLocationSource.includes('location_profile.json'), 'Rust location profile file must be a user-data JSON file');
assert.ok(rustLocationSource.includes('latitude'), 'Rust location profile must persist validated latitude');
assert.ok(rustLocationSource.includes('longitude'), 'Rust location profile must persist validated longitude');
assert.ok(rustLocationSource.includes('geocode_location'), 'Rust location profile save must validate coordinates once');
assert.ok(rustLocationSource.includes('save_location_profile'), 'Rust save command must exist');
assert.ok(rustLocationSource.includes('clear_location_profile'), 'Rust clear command must exist');
assert.ok(rustModSource.includes('pub mod location_profile'), 'Location profile command module must be registered');
assert.ok(rustLibSource.includes('commands::location_profile::get_location_profile'), 'Location profile get command must be invokable');
assert.ok(rustLibSource.includes('commands::location_profile::save_location_profile'), 'Location profile save command must be invokable');

assert.ok(memorySource.includes('redactPreciseLocationText'), 'COE memory must use location redaction');
assert.ok(consoleCaptureSource.includes('redactPreciseLocationText'), 'Debug context capture must redact precise location before attach/export');
assert.ok(rustSessionSource.includes('[redacted-location]'), 'Rust COE session store must redact coordinates');
assert.ok(rustSessionSource.includes('[redacted-zip]'), 'Rust COE session store must redact home ZIP phrases');
assert.ok(!beeTemplatesSource.includes('external IP address'), 'DugBee templates must not advertise IP location as reliable');
assert.equal(packageJson.scripts['test:coe-location'], 'node scripts/test_coe_location_context_contract.cjs');

console.log('COE location context OK (source ranking, AppData profile, permission path, redaction, exact-location refusal)');
