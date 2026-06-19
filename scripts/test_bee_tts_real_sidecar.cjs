const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
function argValue(name) {
  const index = process.argv.indexOf(name);
  if (index < 0 || index + 1 >= process.argv.length) return null;
  return process.argv[index + 1];
}

const forcePiperOffline = process.argv.includes('--force-piper-offline');
const scriptPathOverride = argValue('--script-path');
const pythonPathOverride = argValue('--python-path');
const evidenceRoot = path.join(
  root,
  'test-results',
  forcePiperOffline
    ? 'bee-tts-real-piper-offline'
    : scriptPathOverride || pythonPathOverride
      ? 'bee-tts-real-script-override'
      : 'bee-tts-real-sidecar',
);
const pythonEnvCache = path.join(root, 'test-results', 'bee-tts-real-sidecar', 'python_env_cache');
fs.mkdirSync(evidenceRoot, { recursive: true });

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function candidatePythonPaths() {
  const candidates = [];
  if (pythonPathOverride) candidates.push(path.resolve(root, pythonPathOverride));
  if (process.env.BEE_TTS_PYTHON) candidates.push(process.env.BEE_TTS_PYTHON);
  if (process.env.MORE_AI_BEE_TTS_PYTHON_PATH) candidates.push(process.env.MORE_AI_BEE_TTS_PYTHON_PATH);
  if (process.platform === 'win32') {
    candidates.push(path.join(os.homedir(), '.more_ai', 'python_embed', 'python.exe'));
    candidates.push(path.join(pythonEnvCache, 'python.exe'));
  } else {
    candidates.push(path.join(os.homedir(), '.more_ai', 'python_embed', 'bin', 'python3'));
    candidates.push('python3');
    candidates.push(path.join(pythonEnvCache, 'bin', 'python3'));
  }
  return [...new Set(candidates.filter(Boolean))];
}

function readChunk(fd, offset, length) {
  const buffer = Buffer.alloc(length);
  fs.readSync(fd, buffer, 0, length, offset);
  return buffer;
}

function findEndOfCentralDirectory(fd, zipSize) {
  const tailLength = Math.min(zipSize, 66_000);
  const tail = readChunk(fd, zipSize - tailLength, tailLength);
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      return {
        centralDirSize: tail.readUInt32LE(i + 12),
        centralDirOffset: tail.readUInt32LE(i + 16),
      };
    }
  }
  throw new Error('Cannot find ZIP central directory in python_env.zip');
}

function extractPythonEnvZip(zipPath, destination) {
  fs.mkdirSync(destination, { recursive: true });
  const pythonExe = process.platform === 'win32'
    ? path.join(destination, 'python.exe')
    : path.join(destination, 'bin', 'python3');
  if (fs.existsSync(pythonExe)) return pythonExe;

  const fd = fs.openSync(zipPath, 'r');
  try {
    const zipSize = fs.statSync(zipPath).size;
    const eocd = findEndOfCentralDirectory(fd, zipSize);
    if (eocd.centralDirOffset === 0xffffffff || eocd.centralDirSize === 0xffffffff) {
      throw new Error('ZIP64 python_env.zip is not supported by this lightweight extractor');
    }

    const centralDir = readChunk(fd, eocd.centralDirOffset, eocd.centralDirSize);
    let offset = 0;
    while (offset < centralDir.length) {
      if (centralDir.readUInt32LE(offset) !== 0x02014b50) {
        throw new Error(`Invalid ZIP central directory entry at offset ${offset}`);
      }
      const method = centralDir.readUInt16LE(offset + 10);
      const compressedSize = centralDir.readUInt32LE(offset + 20);
      const fileNameLength = centralDir.readUInt16LE(offset + 28);
      const extraLength = centralDir.readUInt16LE(offset + 30);
      const commentLength = centralDir.readUInt16LE(offset + 32);
      const localHeaderOffset = centralDir.readUInt32LE(offset + 42);
      const fileName = centralDir.toString('utf8', offset + 46, offset + 46 + fileNameLength).replace(/\\/g, '/');
      const nextOffset = offset + 46 + fileNameLength + extraLength + commentLength;
      offset = nextOffset;

      if (!fileName || fileName.endsWith('/')) {
        fs.mkdirSync(path.join(destination, fileName), { recursive: true });
        continue;
      }
      const target = path.resolve(destination, fileName);
      if (!target.startsWith(path.resolve(destination) + path.sep)) {
        throw new Error(`Unsafe ZIP path: ${fileName}`);
      }

      const localHeader = readChunk(fd, localHeaderOffset, 30);
      if (localHeader.readUInt32LE(0) !== 0x04034b50) {
        throw new Error(`Invalid ZIP local header for ${fileName}`);
      }
      const localNameLength = localHeader.readUInt16LE(26);
      const localExtraLength = localHeader.readUInt16LE(28);
      const dataOffset = localHeaderOffset + 30 + localNameLength + localExtraLength;
      const compressed = readChunk(fd, dataOffset, compressedSize);
      const content = method === 0
        ? compressed
        : method === 8
          ? zlib.inflateRawSync(compressed)
          : null;
      if (!content) throw new Error(`Unsupported ZIP compression method ${method} for ${fileName}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  } finally {
    fs.closeSync(fd);
  }

  if (!fs.existsSync(pythonExe)) {
    throw new Error(`Extracted python_env.zip, but Python was not found at ${pythonExe}`);
  }
  return pythonExe;
}

function resolvePythonPath() {
  for (const candidate of candidatePythonPaths()) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const zipPath = path.join(root, 'src-tauri', 'resources', 'python_env.zip');
  if (fs.existsSync(zipPath)) {
    return extractPythonEnvZip(zipPath, pythonEnvCache);
  }
  if (process.env.BEE_TTS_ALLOW_PATH_PYTHON === '1') {
    return process.platform === 'win32' ? 'python' : 'python3';
  }
  throw new Error('No Bee TTS Python runtime found. Set BEE_TTS_PYTHON or provide src-tauri/resources/python_env.zip.');
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function fetchJson(url, token, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { 'X-More-AI-Token': token },
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { response, text, json };
  } finally {
    clearTimeout(timeout);
  }
}

async function postSpeak(url, token, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-More-AI-Token': token,
      },
      body: JSON.stringify({ text: 'DugBee real sidecar audio gate.' }),
      signal: controller.signal,
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    return { response, buffer };
  } finally {
    clearTimeout(timeout);
  }
}

function appendStreamToFile(stream, file) {
  const output = fs.createWriteStream(file, { flags: 'a' });
  stream.pipe(output);
  return output;
}

async function main() {
  const stamp = timestamp();
  const runDir = path.join(evidenceRoot, stamp);
  fs.mkdirSync(runDir, { recursive: true });

  const evidenceFile = forcePiperOffline
    ? 'bee-tts-real-piper-offline.json'
    : scriptPathOverride || pythonPathOverride
      ? 'bee-tts-real-script-override.json'
      : 'bee-tts-real-sidecar.json';
  const evidencePath = path.join(runDir, evidenceFile);
  const stdoutPath = path.join(runDir, 'bee-tts-stdout.log');
  const stderrPath = path.join(runDir, 'bee-tts-stderr.log');
  const scriptPath = scriptPathOverride ? path.resolve(root, scriptPathOverride) : path.join(root, 'bee_server.py');
  const pythonPath = resolvePythonPath();
  const port = await freePort();
  const token = crypto.randomBytes(16).toString('hex');
  const baseUrl = `http://127.0.0.1:${port}`;
  const evidence = {
    generatedAt: new Date().toISOString(),
    ok: false,
    mode: forcePiperOffline
      ? 'force_piper_offline'
      : scriptPathOverride || pythonPathOverride
        ? 'script_or_python_override'
        : 'default_engine',
    port,
    pythonPath,
    scriptPath,
    runDir,
    stdoutPath,
    stderrPath,
    diagnosticsStatus: null,
    diagnosticsServer: null,
    speakStatus: null,
    audioBytes: 0,
    contentType: null,
    engineHeader: null,
    failure: null,
  };

  let child = null;
  let stdoutFile = null;
  let stderrFile = null;
  try {
    assert.ok(fs.existsSync(scriptPath), `bee_server.py missing at ${scriptPath}`);
    child = spawn(pythonPath, [scriptPath, '--port', String(port), '--token', token], {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        MORE_AI_BEE_TTS_SCRIPT_SOURCE: 'real_sidecar_test',
        MORE_AI_BEE_TTS_SCRIPT_PATH: scriptPath,
        MORE_AI_BEE_TTS_PYTHON_PATH: pythonPath,
        MORE_AI_BEE_TTS_LOG_DIR: runDir,
        ...(forcePiperOffline ? { MORE_AI_BEE_TTS_DISABLE_EDGE: '1' } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    evidence.processId = child.pid;
    stdoutFile = appendStreamToFile(child.stdout, stdoutPath);
    stderrFile = appendStreamToFile(child.stderr, stderrPath);

    let diagnostics = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Bee TTS sidecar exited early with code ${child.exitCode}`);
      }
      try {
        diagnostics = await fetchJson(`${baseUrl}/diagnostics`, token, 2500);
        if (diagnostics.response.ok && (!forcePiperOffline || diagnostics.json?.piper_ready === true)) break;
      } catch {
        diagnostics = null;
      }
      await wait(1000);
    }
    if (!diagnostics) throw new Error('Bee TTS /diagnostics did not respond within 30 seconds.');
    if (forcePiperOffline && diagnostics.json?.piper_ready !== true) {
      throw new Error('Bee TTS Piper offline mode did not report piper_ready=true within 30 seconds.');
    }

    evidence.diagnosticsStatus = diagnostics.response.status;
    evidence.diagnosticsServer = diagnostics.json?.server ?? null;
    evidence.diagnostics = diagnostics.json;
    assert.equal(diagnostics.response.status, 200, `/diagnostics returned HTTP ${diagnostics.response.status}: ${diagnostics.text}`);
    assert.equal(diagnostics.json?.server, 'online', '/diagnostics did not report server=online');
    if (forcePiperOffline) {
      assert.equal(diagnostics.json?.edge_tts_disabled, true, 'Piper offline mode did not disable edge-tts');
      assert.equal(diagnostics.json?.piper_ready, true, 'Piper offline mode did not report piper_ready=true');
    }

    const speak = await postSpeak(`${baseUrl}/speak`, token, 45_000);
    evidence.speakStatus = speak.response.status;
    evidence.audioBytes = speak.buffer.byteLength;
    evidence.contentType = speak.response.headers.get('content-type');
    evidence.engineHeader = speak.response.headers.get('x-more-ai-tts-engine');

    assert.equal(speak.response.status, 200, `/speak returned HTTP ${speak.response.status}: ${speak.buffer.toString('utf8', 0, Math.min(500, speak.buffer.length))}`);
    assert.ok(evidence.audioBytes >= 64, `/speak returned too little audio: ${evidence.audioBytes} bytes`);
    assert.ok(String(evidence.contentType || '').toLowerCase().startsWith('audio/'), `/speak content-type was not audio: ${evidence.contentType}`);
    assert.ok(String(evidence.engineHeader || '').trim(), '/speak did not include X-More-AI-TTS-Engine');
    if (forcePiperOffline) {
      assert.ok(String(evidence.contentType || '').toLowerCase().startsWith('audio/wav'), `/speak did not return Piper WAV audio: ${evidence.contentType}`);
      assert.match(String(evidence.engineHeader || ''), /^piper \(/, `/speak did not use Piper: ${evidence.engineHeader}`);
    }

    const postSpeakDiagnostics = await fetchJson(`${baseUrl}/diagnostics`, token, 5000);
    evidence.postSpeakDiagnosticsStatus = postSpeakDiagnostics.response.status;
    evidence.postSpeakDiagnostics = postSpeakDiagnostics.json;
    assert.equal(postSpeakDiagnostics.response.status, 200, `/diagnostics after /speak returned HTTP ${postSpeakDiagnostics.response.status}`);
    assert.equal(postSpeakDiagnostics.json?.last_engine_used, evidence.engineHeader, 'post-speak diagnostics did not match the /speak engine header');
    assert.ok(Number(postSpeakDiagnostics.json?.total_speak_calls ?? 0) >= 1, 'post-speak diagnostics did not record the /speak call');
    if (forcePiperOffline) {
      assert.ok(Number(postSpeakDiagnostics.json?.piper_success_count ?? 0) >= 1, 'post-speak diagnostics did not record a Piper success');
      assert.equal(Number(postSpeakDiagnostics.json?.edge_success_count ?? 0), 0, 'Piper offline mode unexpectedly recorded an Edge TTS success');
    }

    evidence.ok = true;
    fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.log(`PASS: real Bee TTS ${forcePiperOffline ? 'Piper offline' : 'sidecar'} gate passed. Evidence: ${evidencePath}`);
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error);
    fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.error(`FAIL: real Bee TTS ${forcePiperOffline ? 'Piper offline' : 'sidecar'} gate failed. Evidence: ${evidencePath}`);
    throw error;
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await wait(750);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    if (stdoutFile) stdoutFile.end();
    if (stderrFile) stderrFile.end();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
