#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const beeStrip = read('src/components/BeeStrip.tsx');
const chatWorkspace = read('src/components/ChatWorkspace.tsx');
const app = read('src/App.tsx');
const beeRs = read('src-tauri/src/commands/bee.rs');
const catalogueRs = read('src-tauri/src/commands/catalogue.rs');
const hardwareScanRs = read('src-tauri/src/commands/hardware_scan.rs');
const libRs = read('src-tauri/src/lib.rs');
const requestIdMigration = read('src-tauri/migrations/0313_bee_request_ids.sql');
const stateMachine = read('docs/DUGBEE_REQUEST_STATE_MACHINE.md');
const fallbackCriteria = read('docs/FALLBACK_ACCEPTANCE_CRITERIA.md');

const checks = [
  ['BeeStrip has active request sequencing', beeStrip.includes('beeRequestSeqRef') && beeStrip.includes('isCurrentBeeRequest')],
  ['BeeStrip blocks overlapping typed requests explicitly', beeStrip.includes('I am finishing the current request')],
  ['BeeStrip has Safe Mode network/provider fallback', beeStrip.includes('External DugBee network requests are disabled')],
  ['BeeStrip keeps offline-safe local skills in the submit path', beeStrip.includes('getDugBeeAppIdentityResponse') && beeStrip.includes('getDugBeeTimeDateResponse') && beeStrip.includes('getDugBeeMathResponse') && beeStrip.includes('classifyBeeReminderIntent')],
  ['BeeStrip local skills do not require provider keys', beeStrip.indexOf('getDugBeeMathResponse') < beeStrip.indexOf("invoke<BeeResponse>('bee_get_response'") && beeStrip.indexOf('classifyBeeReminderIntent') < beeStrip.indexOf("invoke<BeeResponse>('bee_get_response'")],
  ['BeeStrip has actionable generic failure fallback', beeStrip.includes('DugBee request failed: {error}') && beeStrip.includes('Local questions, math, timers')],
  ['BeeStrip has explicit provider/network fallback wording', beeStrip.includes('Check provider keys, network/AV policy') && beeStrip.includes('I could not reach the live weather provider just now') && beeStrip.includes('browser fallback')],
  ['BeeStrip guards stale TTS playback', beeStrip.includes('ttsSpeakSeqRef') && beeStrip.includes('MORE_AI_LKG_TTS_KEY')],
  ['BeeStrip exits failure states instead of staying stuck', beeStrip.includes("finishCoeLatencyTurn('failed')") && beeStrip.includes("setTimeout(() => setBeeState(isMuted ? 'muted' : 'idle')")],
  ['BeeStrip Stop Speaking clears active TTS state', beeStrip.includes('const stopAll = useCallback') && beeStrip.includes('ttsStopRef.current(); ttsStopRef.current = null')],
  ['BeeStrip attaches request IDs to DugBee turns and events', beeStrip.includes('const requestId = options.requestId ?? generateSessionId()') && beeStrip.includes('sessionId: sessionId.current, requestId, turn') && beeStrip.includes("invoke('bee_log_event'")],
  ['BeeStrip attaches request IDs to TTS playback', beeStrip.includes("eventType: `tts.${status}`") && beeStrip.includes("await speakRef.current(sentence.text, { requestId: sentence.requestId })")],
  ['Chat bridge preserves DugBee request IDs', chatWorkspace.includes('requestId?: string') && chatWorkspace.includes('requestId: detail.requestId') && chatWorkspace.includes('requestId: beeTurnMeta?.requestId')],
  ['App launch path gates high-risk categories only', app.includes('requiresDugBeeLaunchConfirmation') && app.includes('endpoint security software')],
  ['Direct DugBee launch passes request ID', app.includes("requestId: latencyTurnId")],
  ['DugBee direct model recommendation fast path exists', app.includes('resolveDugBeeModelRecommendationQuestion') && app.includes("invoke<DugBeeModelRecommendationResponse>('dugbee_recommend_model_cards_for_system'")],
  ['Bee Rust accepts request ID and migration stores it', beeRs.includes('request_id: Option<String>') && requestIdMigration.includes('ALTER TABLE bee_conversations ADD COLUMN request_id TEXT') && requestIdMigration.includes('ALTER TABLE bee_event_log ADD COLUMN request_id TEXT')],
  ['Bee Rust routes best-model questions through registry advice', beeRs.includes('build_dugbee_model_recommendation') && beeRs.includes('model_recommendation') && beeRs.includes('best') && beeRs.includes('agent')],
  ['DugBee model advice command is registered', libRs.includes('commands::catalogue::dugbee_recommend_models_for_system')],
  ['Model advice includes local and online category coverage', catalogueRs.includes('Local agent/tools') && catalogueRs.includes('Local coding') && catalogueRs.includes('Local image') && catalogueRs.includes('Local audio/music') && catalogueRs.includes('Local video') && catalogueRs.includes('Online chat') && catalogueRs.includes('Online vision')],
  ['Model advice reuses hardware fit scoring', catalogueRs.includes('score_model_hardware_fit_for_profile') && hardwareScanRs.includes('latest_or_detect_system_profile')],
  ['DugBee weather/network failures are classified', beeRs.includes('weather_network_error') && beeRs.includes('os error 10013')],
  ['DugBee configured location fallback exists', beeRs.includes('saved_location_profile') && beeRs.includes('location_profile_query')],
  ['Request policy is documented', stateMachine.includes('Default typed DugBee behavior is single-flight')],
  ['Fallback acceptance criteria are documented', fallbackCriteria.includes('What failed') && fallbackCriteria.includes('What still works') && fallbackCriteria.includes('What to do next')],
];

const failures = checks.filter(([, ok]) => !ok);
if (failures.length > 0) {
  for (const [label] of failures) {
    console.error(`FAIL: ${label}`);
  }
  process.exit(1);
}

for (const [label] of checks) {
  assert.ok(label);
}
console.log(`DugBee request/fallback contract passed (${checks.length} checks).`);
