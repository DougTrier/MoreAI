'use strict';
// clear-dev-ports.cjs — kills stale processes on port 1420 before Vite starts.
// Runs automatically via "npm run dev" so `tauri dev` never hits "port in use".
const { execSync, spawn } = require('child_process');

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

clearPort(1420);

const proc = spawn('npx', ['vite'], { stdio: 'inherit', shell: true });
proc.on('exit', code => process.exit(code ?? 0));
