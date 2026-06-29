#!/usr/bin/env node
// Tiny live IDE model matrix smoke test.
// - Never prints API keys.
// - Writes only small proof artifacts to the requested output directory.
// - Exercises provider-boundary behavior that the mocked UI tests cannot prove.

const fs = require('node:fs/promises');
const path = require('node:path');

const args = process.argv.slice(2);
const outArgIndex = args.findIndex(arg => arg === '--out');
const outputDir = outArgIndex >= 0 && args[outArgIndex + 1]
  ? args[outArgIndex + 1]
  : path.join(process.cwd(), 'test-results', 'live-ide-model-matrix');

const OLLAMA_BASE = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
const LOCAL_MODEL_CANDIDATES = [
  'granite4.1:8b',
  'qwen3.5:9b',
  'qwen3:14b',
  'qwen:latest',
];
const OPENAI_MODEL_CANDIDATES = [
  process.env.OPENAI_IDE_TEST_MODEL,
  'gpt-5.5',
  'gpt-5.4-mini',
  'gpt-4.1-mini',
  'gpt-4o-mini',
].filter(Boolean);
const DEEPSEEK_MODEL_CANDIDATES = [
  process.env.DEEPSEEK_IDE_TEST_MODEL,
  'deepseek-v4-flash',
  'deepseek-chat',
].filter(Boolean);

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function writeArtifact(fileName, content) {
  const safeName = path.basename(fileName);
  const fullPath = path.join(outputDir, safeName);
  await fs.writeFile(fullPath, content, 'utf8');
  return fullPath;
}

async function fetchJson(url, options, timeoutMs = 120000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      const preview = text.slice(0, 320).replace(/[A-Za-z0-9_-]{32,}/g, '[redacted-token-like-value]');
      throw new Error(`HTTP ${response.status}: ${preview}`);
    }
    return json;
  } finally {
    clearTimeout(timeout);
  }
}

function extractFileBlock(text) {
  const match = String(text || '').match(/\[FILE:\s*([^\]\r\n]+)\]\s*```[a-zA-Z0-9_-]*\s*([\s\S]*?)```/);
  if (!match) return null;
  return {
    path: match[1].trim(),
    content: match[2].trimEnd() + '\n',
  };
}

function parseToolCall(message) {
  const call = message?.tool_calls?.[0];
  if (!call?.function) return null;
  const rawArgs = call.function.arguments;
  const parsedArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
  return {
    name: call.function.name,
    path: String(parsedArgs.path || ''),
    content: String(parsedArgs.content || ''),
  };
}

async function getOllamaModels() {
  const json = await fetchJson(`${OLLAMA_BASE}/api/tags`, { method: 'GET' }, 20000);
  return new Set((json?.models || []).map(model => model.name));
}

async function pickLocalModel() {
  const installed = await getOllamaModels();
  return LOCAL_MODEL_CANDIDATES.find(name => installed.has(name)) || null;
}

async function runLocalChat(localModel) {
  const prompt = [
    'You are in More AI IDE Chat Coding mode.',
    'Return exactly one complete file block and no extra commentary:',
    '[FILE: local_chat_probe.js]',
    '```js',
    'export const localChatProbe = "LOCAL_CHAT_OK";',
    '```',
  ].join('\n');
  const json = await fetchJson(`${OLLAMA_BASE}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: localModel,
      prompt,
      stream: false,
      keep_alive: '5m',
      options: { temperature: 0, num_predict: 220 },
    }),
  });
  const block = extractFileBlock(json?.response);
  if (!block || !block.content.includes('LOCAL_CHAT_OK')) {
    throw new Error('Local chat model did not return the expected [FILE] block.');
  }
  const artifact = await writeArtifact('local_chat_probe_response.md', json.response);
  return { ok: true, model: localModel, artifact };
}

async function runLocalTool(localModel) {
  const json = await fetchJson(`${OLLAMA_BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: localModel,
      stream: false,
      messages: [
        { role: 'user', content: 'Use the available tool to write local_tool_probe.txt containing exactly LOCAL_TOOL_OK.' },
      ],
      tools: [{
        type: 'function',
        function: {
          name: 'write_file',
          description: 'Write UTF-8 text to a workspace-relative file.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content'],
          },
        },
      }],
      options: { temperature: 0, num_predict: 220 },
    }),
  });
  const tool = parseToolCall(json?.message);
  if (!tool || tool.name !== 'write_file' || !tool.content.includes('LOCAL_TOOL_OK')) {
    throw new Error('Local model did not return the expected write_file tool call.');
  }
  const artifact = await writeArtifact(tool.path || 'local_tool_probe.txt', tool.content);
  return { ok: true, model: localModel, artifact };
}

async function callOpenAiCompatible({ provider, baseUrl, apiKey, model, messages, tools }) {
  const payload = {
    model,
    messages,
    max_completion_tokens: provider === 'openai' ? 220 : undefined,
    max_tokens: provider === 'openai' ? undefined : 220,
    temperature: provider === 'openai' ? undefined : 0,
    tools,
    tool_choice: tools ? 'auto' : undefined,
  };
  Object.keys(payload).forEach(key => payload[key] === undefined && delete payload[key]);
  return await fetchJson(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

async function runApiChat(provider, baseUrl, apiKey, modelCandidates) {
  let lastError = null;
  for (const model of modelCandidates) {
    try {
      const json = await callOpenAiCompatible({
        provider,
        baseUrl,
        apiKey,
        model,
        messages: [{
          role: 'user',
          content: [
            'You are in More AI IDE Chat Coding mode.',
            'Return exactly one complete file block and no extra commentary:',
            '[FILE: api_chat_probe.js]',
            '```js',
            'export const apiChatProbe = "API_CHAT_OK";',
            '```',
          ].join('\n'),
        }],
      });
      const text = json?.choices?.[0]?.message?.content || '';
      const block = extractFileBlock(text);
      if (!block || !block.content.includes('API_CHAT_OK')) {
        throw new Error('API chat model did not return the expected [FILE] block.');
      }
      const artifact = await writeArtifact(`${provider}_chat_probe_response.md`, text);
      return { ok: true, provider, model, artifact };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`${provider} chat smoke failed.`);
}

async function runApiTool(provider, baseUrl, apiKey, modelCandidates) {
  let lastError = null;
  for (const model of modelCandidates) {
    try {
      const json = await callOpenAiCompatible({
        provider,
        baseUrl,
        apiKey,
        model,
        messages: [{
          role: 'user',
          content: `Use the available tool to write ${provider}_tool_probe.txt containing exactly API_TOOL_OK.`,
        }],
        tools: [{
          type: 'function',
          function: {
            name: 'write_file',
            description: 'Write UTF-8 text to a workspace-relative file.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                content: { type: 'string' },
              },
              required: ['path', 'content'],
              additionalProperties: false,
            },
          },
        }],
      });
      const message = json?.choices?.[0]?.message;
      const tool = parseToolCall(message);
      if (!tool || tool.name !== 'write_file' || !tool.content.includes('API_TOOL_OK')) {
        throw new Error('API model did not return the expected write_file tool call.');
      }
      const artifact = await writeArtifact(tool.path || `${provider}_tool_probe.txt`, tool.content);
      return { ok: true, provider, model, artifact };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`${provider} tool smoke failed.`);
}

async function record(label, fn) {
  try {
    const result = await fn();
    return { label, status: 'pass', ...result };
  } catch (error) {
    return { label, status: 'fail', error: String(error.message || error) };
  }
}

async function main() {
  await ensureDir(outputDir);
  const results = [];
  const localModel = await pickLocalModel().catch(() => null);

  if (localModel) {
    results.push(await record('local_chat_coding', () => runLocalChat(localModel)));
    results.push(await record('local_tool_call_coding', () => runLocalTool(localModel)));
  } else {
    results.push({ label: 'local_chat_coding', status: 'skip', error: 'No preferred local Ollama coding model installed.' });
    results.push({ label: 'local_tool_call_coding', status: 'skip', error: 'No preferred local Ollama coding model installed.' });
  }

  const openAiKey = process.env.OPENAI_API_KEY;
  let openAiChat = null;
  let openAiTool = null;
  if (openAiKey) {
    openAiChat = await record('api_openai_chat_coding', () =>
      runApiChat('openai', 'https://api.openai.com/v1', openAiKey, OPENAI_MODEL_CANDIDATES));
    openAiTool = await record('api_openai_tool_call_coding', () =>
      runApiTool('openai', 'https://api.openai.com/v1', openAiKey, OPENAI_MODEL_CANDIDATES));
    results.push(openAiChat, openAiTool);
  } else {
    results.push({ label: 'api_openai_chat_coding', status: 'skip', error: 'OPENAI_API_KEY not available.' });
    results.push({ label: 'api_openai_tool_call_coding', status: 'skip', error: 'OPENAI_API_KEY not available.' });
  }

  const deepSeekKey = process.env.DEEPSEEK_API_KEY || process.env.MORE_AI_DEEPSEEK_API_KEY;
  if (deepSeekKey) {
    results.push(await record('api_deepseek_chat_coding', () =>
      runApiChat('deepseek', 'https://api.deepseek.com/v1', deepSeekKey, DEEPSEEK_MODEL_CANDIDATES)));
    results.push(await record('api_deepseek_tool_call_coding', () =>
      runApiTool('deepseek', 'https://api.deepseek.com/v1', deepSeekKey, DEEPSEEK_MODEL_CANDIDATES)));
  } else {
    results.push({ label: 'api_deepseek_chat_coding', status: 'skip', error: 'No DeepSeek key environment name available.' });
    results.push({ label: 'api_deepseek_tool_call_coding', status: 'skip', error: 'No DeepSeek key environment name available.' });
  }

  const localChat = results.find(r => r.label === 'local_chat_coding');
  const localTool = results.find(r => r.label === 'local_tool_call_coding');
  results.push({
    label: 'mixed_manual_chat_local_plus_api',
    status: localChat?.status === 'pass' && openAiChat?.status === 'pass' ? 'pass' : 'skip',
    local_status: localChat?.status,
    api_status: openAiChat?.status,
    note: 'Provider-boundary proof for More AI manual Chat Coding parallel local+API route.',
  });
  results.push({
    label: 'mixed_tool_swarm_local_plus_api',
    status: localTool?.status === 'pass' && openAiTool?.status === 'pass' ? 'pass' : 'skip',
    local_status: localTool?.status,
    api_status: openAiTool?.status,
    note: 'Provider-boundary proof for Conductor-style local+API tool worker mix.',
  });

  const summaryPath = await writeArtifact('live_ide_model_matrix_summary.json', JSON.stringify({
    generated_at: new Date().toISOString(),
    output_dir: outputDir,
    local_model: localModel,
    results,
  }, null, 2));

  for (const item of results) {
    const extra = item.model ? ` (${item.model})` : '';
    console.log(`${item.status.toUpperCase()} ${item.label}${extra}`);
  }
  console.log(`SUMMARY ${summaryPath}`);

  const hardFailures = results.filter(r => r.status === 'fail');
  if (hardFailures.length > 0) process.exitCode = 1;
}

main().catch(error => {
  console.error(String(error.message || error));
  process.exit(1);
});
