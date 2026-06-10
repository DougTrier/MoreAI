const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const workspace = read('src', 'components', 'ExternalAppsWorkspace.tsx');
const commands = read('src-tauri', 'src', 'commands', 'external_apps.rs');
const lib = read('src-tauri', 'src', 'lib.rs');
const migration = read('src-tauri', 'migrations', '0307_external_app_api_contract.sql');
const packageJson = JSON.parse(read('package.json'));

for (const column of [
  'endpoint_url',
  'auth_type',
  'api_key_ref',
  'scopes_json',
  'rate_limit_per_min',
  'test_path',
  'last_test_status',
  'last_test_at',
]) {
  assert.match(migration, new RegExp(`ADD COLUMN ${column}`), `migration must add ${column}`);
  assert.match(commands, new RegExp(column), `external_apps.rs must use ${column}`);
}

assert.match(commands, /pub struct ExternalAppTestResult/);
assert.match(commands, /pub struct DetectedDesktopAiApp/);
assert.match(commands, /pub struct ExternalAppDataAnswer/);
assert.match(commands, /pub async fn test_external_app_connection/);
assert.match(commands, /pub async fn detect_compatible_ai_desktop_apps/);
assert.match(commands, /pub async fn approve_desktop_ai_app_bridge/);
assert.match(commands, /pub async fn query_external_app_data/);
assert.match(commands, /compose_external_app_test_url/);
assert.match(commands, /desktop_ai_app_specs/);
assert.match(commands, /chatgpt_desktop/);
assert.match(commands, /claude_desktop/);
assert.match(commands, /gemini_desktop/);
assert.match(commands, /copilot_desktop/);
assert.match(commands, /cursor_desktop/);
assert.match(commands, /lm_studio_desktop/);
assert.match(commands, /ollama_desktop/);
assert.match(commands, /comfyui_desktop/);
assert.match(commands, /human_name_aliases/);
assert.match(commands, /desktop_ai_bridge_capabilities/);
assert.match(commands, /read_approved_response/);
assert.match(commands, /crate::key_store::retrieve_key/);
assert.match(commands, /reqwest::Client::builder\(\)/);
assert.match(commands, /UPDATE external_apps SET last_test_status/);
assert.match(commands, /INSERT INTO app_executions/);
assert.match(commands, /connection_test/);
assert.match(commands, /rate_limit_per_min\.max\(1\)/);
assert.match(commands, /rate_limit_per_min: Option<i64>/);
assert.match(commands, /scopes: Option<Vec<String>>/);

assert.match(lib, /commands::external_apps::test_external_app_connection/);
assert.match(lib, /commands::external_apps::detect_compatible_ai_desktop_apps/);
assert.match(lib, /commands::external_apps::approve_desktop_ai_app_bridge/);
assert.match(lib, /commands::external_apps::query_external_app_data/);
assert.match(lib, /commands::agent_layer::generate_agent_token/);

assert.match(workspace, /interface ExternalAppDetail/);
assert.match(workspace, /interface ExternalAppTestResult/);
assert.match(workspace, /interface DetectedDesktopAiApp/);
assert.match(workspace, /interface ExternalAppDataAnswer/);
assert.match(workspace, /interface GeneratedToken/);
assert.match(workspace, /Inbound API Contract/);
assert.match(workspace, /Endpoint URL/);
assert.match(workspace, /Auth Type/);
assert.match(workspace, /API Key Reference/);
assert.match(workspace, /Rate Limit \/ Min/);
assert.match(workspace, /Test Path/);
assert.match(workspace, /Scopes/);
assert.match(workspace, /handleSaveAndTest/);
assert.match(workspace, /test_external_app_connection/);
assert.match(workspace, /Save \+ Test/);
assert.match(workspace, /data-testid="desktop-ai-bridge-panel"/);
assert.match(workspace, /detect_compatible_ai_desktop_apps/);
assert.match(workspace, /approve_desktop_ai_app_bridge/);
assert.match(workspace, /generate_agent_token/);
assert.match(workspace, /query_external_app_data/);
assert.match(workspace, /DugBee and COE can use this same approved endpoint path/);
assert.match(workspace, /More AI API Key for Your Apps/);
assert.match(workspace, /AI Desktop Bridges/);

assert.equal(packageJson.scripts['test:external-apps'], 'node scripts/test_external_apps_contract.cjs');

console.log('External apps/API integration contract passed');
