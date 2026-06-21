'use strict';
// clear-dev-ports.cjs — kills stale processes on port 1420 before Vite starts.
// Runs automatically via "npm run dev" so `tauri dev` never hits "port in use".
const path = require('path');
const { execFileSync, execSync, spawn } = require('child_process');

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function clearStaleDebugApp() {
  if (process.platform !== 'win32') return;

  const debugExe = path.resolve(__dirname, '..', 'src-tauri', 'target', 'debug', 'MoreAI.exe');
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$target = ${psQuote(debugExe)}`,
    '$targetLower = $target.ToLowerInvariant()',
    'Get-CimInstance Win32_Process -Filter "Name = \'MoreAI.exe\'"',
    '| Where-Object {',
    '  $exe = ([string]$_.ExecutablePath).Replace("\\\\?\\", "").ToLowerInvariant();',
    '  $cmd = ([string]$_.CommandLine).Replace("\\\\?\\", "").ToLowerInvariant();',
    '  $exe -eq $targetLower -or $cmd.Contains($targetLower)',
    '}',
    '| ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Output $_.ProcessId }',
  ].join(' ');

  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
    if (out) {
      console.log(`[dev] Closed stale MoreAI debug app (PID ${out.split(/\s+/).join(', ')})`);
    }
  } catch (_) {}
}

function clearPort(port) {
  try {
    if (process.platform === 'win32') {
      const out = execSync('netstat -ano', { encoding: 'utf8', stdio: ['pipe','pipe','ignore'] });
      for (const line of out.split('\n')) {
        const m = line.match(new RegExp(`:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`));
        if (m && m[1] !== '0') {
          try {
            execSync(`taskkill /F /PID ${m[1]}`, { stdio: 'ignore' });
            console.log(`[dev] Cleared port ${port} (PID ${m[1]})`);
          } catch (_) {}
        }
      }
    } else {
      const pid = execSync(`lsof -ti :${port} 2>/dev/null`, { encoding: 'utf8' }).trim();
      if (pid) {
        execSync(`kill -9 ${pid}`, { stdio: 'ignore' });
        console.log(`[dev] Cleared port ${port} (PID ${pid})`);
      }
    }
  } catch (_) {}
}

clearStaleDebugApp();
clearPort(1420);

const proc = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', '1420', '--strictPort'], { stdio: 'inherit', shell: true });
proc.on('exit', code => process.exit(code ?? 0));
