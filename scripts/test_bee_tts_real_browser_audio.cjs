const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const evidenceRoot = path.join(root, 'test-results', 'bee-tts-real-browser-audio');
const sharedPythonEnvCache = path.join(root, 'test-results', 'bee-tts-real-sidecar', 'python_env_cache');
fs.mkdirSync(evidenceRoot, { recursive: true });

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function candidatePythonPaths() {
  const candidates = [];
  if (process.env.BEE_TTS_PYTHON) candidates.push(process.env.BEE_TTS_PYTHON);
  if (process.env.MORE_AI_BEE_TTS_PYTHON_PATH) candidates.push(process.env.MORE_AI_BEE_TTS_PYTHON_PATH);
  if (process.platform === 'win32') {
    candidates.push(path.join(os.homedir(), '.more_ai', 'python_embed', 'python.exe'));
    candidates.push(path.join(sharedPythonEnvCache, 'python.exe'));
  } else {
    candidates.push(path.join(os.homedir(), '.more_ai', 'python_embed', 'bin', 'python3'));
    candidates.push(path.join(sharedPythonEnvCache, 'bin', 'python3'));
    candidates.push('python3');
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
      offset += 46 + fileNameLength + extraLength + commentLength;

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
    return extractPythonEnvZip(zipPath, sharedPythonEnvCache);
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

function appendStreamToFile(stream, file) {
  const output = fs.createWriteStream(file, { flags: 'a' });
  stream.pipe(output);
  return output;
}

async function decodeAndStartAudioInChromium(baseUrl, token) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      extraHTTPHeaders: { 'X-More-AI-Token': token },
    });
    const page = await context.newPage();
    const diagnosticsResponse = await page.goto(`${baseUrl}/diagnostics`, {
      waitUntil: 'domcontentloaded',
      timeout: 10_000,
    });
    assert.ok(diagnosticsResponse, 'Chromium did not receive a /diagnostics response');
    assert.equal(diagnosticsResponse.status(), 200, `Chromium /diagnostics returned HTTP ${diagnosticsResponse.status()}`);

    return await page.evaluate(async ({ authToken }) => {
      const response = await fetch('/speak', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-More-AI-Token': authToken,
        },
        body: JSON.stringify({ text: 'DugBee real Chromium audio decode gate.' }),
      });
      const contentType = response.headers.get('content-type');
      const engineHeader = response.headers.get('x-more-ai-tts-engine');
      const buffer = await response.arrayBuffer();
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) throw new Error('AudioContext is not available in Chromium');
      const ctx = new AudioContextCtor();
      try {
        const decoded = await ctx.decodeAudioData(buffer.slice(0));
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => undefined);
        }
        const startTime = ctx.currentTime;
        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(ctx.destination);
        source.start(0);
        await new Promise(resolve => setTimeout(resolve, 150));
        let stopped = true;
        try {
          source.stop();
        } catch {
          stopped = false;
        }
        return {
          speakStatus: response.status,
          audioBytes: buffer.byteLength,
          contentType,
          engineHeader,
          decodeDurationSeconds: decoded.duration,
          decodeSampleRate: decoded.sampleRate,
          decodeChannels: decoded.numberOfChannels,
          audioContextStateAfterStart: ctx.state,
          playbackStarted: true,
          playbackClockAdvanced: ctx.currentTime > startTime,
          sourceStopCalled: stopped,
        };
      } finally {
        await ctx.close().catch(() => undefined);
      }
    }, { authToken: token });
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function main() {
  const stamp = timestamp();
  const runDir = path.join(evidenceRoot, stamp);
  fs.mkdirSync(runDir, { recursive: true });

  const evidencePath = path.join(runDir, 'bee-tts-real-browser-audio.json');
  const stdoutPath = path.join(runDir, 'bee-tts-stdout.log');
  const stderrPath = path.join(runDir, 'bee-tts-stderr.log');
  const scriptPath = path.join(root, 'bee_server.py');
  const pythonPath = resolvePythonPath();
  const port = await freePort();
  const token = crypto.randomBytes(16).toString('hex');
  const baseUrl = `http://127.0.0.1:${port}`;
  const evidence = {
    generatedAt: new Date().toISOString(),
    ok: false,
    port,
    pythonPath,
    scriptPath,
    runDir,
    stdoutPath,
    stderrPath,
    diagnosticsStatus: null,
    diagnosticsServer: null,
    browserSpeakStatus: null,
    audioBytes: 0,
    contentType: null,
    engineHeader: null,
    decodeDurationSeconds: null,
    decodeSampleRate: null,
    decodeChannels: null,
    playbackStarted: false,
    playbackClockAdvanced: false,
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
        MORE_AI_BEE_TTS_SCRIPT_SOURCE: 'real_browser_audio_test',
        MORE_AI_BEE_TTS_SCRIPT_PATH: scriptPath,
        MORE_AI_BEE_TTS_PYTHON_PATH: pythonPath,
        MORE_AI_BEE_TTS_LOG_DIR: runDir,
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
        if (diagnostics.response.ok) break;
      } catch {
        diagnostics = null;
      }
      await wait(1000);
    }
    if (!diagnostics) throw new Error('Bee TTS /diagnostics did not respond within 30 seconds.');

    evidence.diagnosticsStatus = diagnostics.response.status;
    evidence.diagnosticsServer = diagnostics.json?.server ?? null;
    evidence.diagnostics = diagnostics.json;
    assert.equal(diagnostics.response.status, 200, `/diagnostics returned HTTP ${diagnostics.response.status}: ${diagnostics.text}`);
    assert.equal(diagnostics.json?.server, 'online', '/diagnostics did not report server=online');

    const browserAudio = await decodeAndStartAudioInChromium(baseUrl, token);
    evidence.browserSpeakStatus = browserAudio.speakStatus;
    evidence.audioBytes = browserAudio.audioBytes;
    evidence.contentType = browserAudio.contentType;
    evidence.engineHeader = browserAudio.engineHeader;
    evidence.decodeDurationSeconds = browserAudio.decodeDurationSeconds;
    evidence.decodeSampleRate = browserAudio.decodeSampleRate;
    evidence.decodeChannels = browserAudio.decodeChannels;
    evidence.audioContextStateAfterStart = browserAudio.audioContextStateAfterStart;
    evidence.playbackStarted = browserAudio.playbackStarted;
    evidence.playbackClockAdvanced = browserAudio.playbackClockAdvanced;
    evidence.sourceStopCalled = browserAudio.sourceStopCalled;

    assert.equal(evidence.browserSpeakStatus, 200, `/speak returned HTTP ${evidence.browserSpeakStatus} in Chromium`);
    assert.ok(evidence.audioBytes >= 64, `/speak returned too little audio in Chromium: ${evidence.audioBytes} bytes`);
    assert.ok(String(evidence.contentType || '').toLowerCase().startsWith('audio/'), `/speak content-type was not audio: ${evidence.contentType}`);
    assert.ok(String(evidence.engineHeader || '').trim(), '/speak did not include X-More-AI-TTS-Engine');
    assert.ok(Number(evidence.decodeDurationSeconds) > 0, 'Chromium AudioContext decoded zero-duration audio');
    assert.ok(Number(evidence.decodeSampleRate) > 0, 'Chromium AudioContext decoded invalid sample rate');
    assert.ok(Number(evidence.decodeChannels) > 0, 'Chromium AudioContext decoded invalid channel count');
    assert.equal(evidence.playbackStarted, true, 'Chromium AudioContext buffer source did not start');

    const postSpeakDiagnostics = await fetchJson(`${baseUrl}/diagnostics`, token, 5000);
    evidence.postSpeakDiagnosticsStatus = postSpeakDiagnostics.response.status;
    evidence.postSpeakDiagnostics = postSpeakDiagnostics.json;
    assert.equal(postSpeakDiagnostics.response.status, 200, `/diagnostics after Chromium /speak returned HTTP ${postSpeakDiagnostics.response.status}`);
    assert.equal(postSpeakDiagnostics.json?.last_engine_used, evidence.engineHeader, 'post-speak diagnostics did not match the Chromium /speak engine header');
    assert.ok(Number(postSpeakDiagnostics.json?.total_speak_calls ?? 0) >= 1, 'post-speak diagnostics did not record the Chromium /speak call');

    evidence.ok = true;
    fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.log(`PASS: real Bee TTS Chromium audio decode gate passed. Evidence: ${evidencePath}`);
  } catch (error) {
    evidence.failure = error instanceof Error ? error.message : String(error);
    fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.error(`FAIL: real Bee TTS Chromium audio decode gate failed. Evidence: ${evidencePath}`);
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
