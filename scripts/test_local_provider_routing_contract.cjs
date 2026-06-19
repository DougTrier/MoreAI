const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const modelCompletion = read('src-tauri', 'src', 'commands', 'model_completion.rs');
const agentTools = read('src-tauri', 'src', 'commands', 'agent_tools.rs');

for (const [label, source] of [
  ['model_completion.rs', modelCompletion],
  ['agent_tools.rs', agentTools],
]) {
  assert.match(source, /fn resolve_base_url\(provider_type: &str, endpoint_url: &str\) -> Result<String, String>/, `${label} must fail closed from its route resolver`);
  assert.match(source, /"ollama" => Ok\("http:\/\/127\.0\.0\.1:11434"\.to_string\(\)\)/, `${label} must keep the safe Ollama default`);
  assert.match(source, /"lm_studio" => Ok\("http:\/\/127\.0\.0\.1:1234\/v1"\.to_string\(\)\)/, `${label} must use the LM Studio local OpenAI-compatible default`);
  assert.match(source, /"vllm" => Ok\("http:\/\/127\.0\.0\.1:8000\/v1"\.to_string\(\)\)/, `${label} must use the vLLM local OpenAI-compatible default`);
  assert.match(source, /"llama_cpp" \| "bitnet" => Err\(format!\(/, `${label} must require explicit llama.cpp/BitNet endpoints`);
  assert.doesNotMatch(source, /"ollama" \| "llama_cpp" \| "lm_studio" \| "vllm" => "http:\/\/localhost:11434"/, `${label} must not group all local providers onto Ollama`);
  assert.doesNotMatch(source, /_ => "http:\/\/localhost:11434"/, `${label} must not fall back unknown providers to Ollama`);
  assert.match(source, /local_provider_defaults_do_not_fall_back_to_ollama/, `${label} must include local routing regression tests`);
}

assert.match(modelCompletion, /let base = resolve_base_url\(&provider_type, &endpoint_url\)\?;/);
assert.match(agentTools, /let base_url = resolve_base_url\(&provider_type, &endpoint_url\)\?;/);

console.log('Local provider routing contract passed');
