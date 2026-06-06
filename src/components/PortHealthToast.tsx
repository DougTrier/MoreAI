// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * PortHealthToast — startup zombie-port detection toast
 * =====================================================
 * Listens for the `services:zombie_alert` backend event emitted when ports
 * remain occupied after the startup cleanup pass.  Displays one dismissible
 * toast per blocked port with a "Kill & Clear" one-click button.
 *
 * DIFFERENTIATION LOGIC (Rust side, see commands/port_manager.rs):
 *   Good port  — the port is free; nothing to show.
 *   Zombie     — port is in-use but the PID no longer corresponds to a live
 *                process we know (TIME_WAIT socket from a crashed previous run).
 *   Conflict   — port held by a live foreign PID (e.g. another app bound 7875).
 * Both zombie and conflict are surfaced here as "blocked"; the Kill & Clear
 * button calls `kill_port` which uses taskkill /F on the owning PID in both
 * cases, so the user never has to open Task Manager.
 */

import { useState, useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import './PortHealthToast.css';

interface ZombieAlertPayload {
  ports: number[];
}

interface PortStatus {
  port: number;
  label: string;
  desc: string;
  in_use: boolean;
  pid: number | null;
}

interface ZombiePort {
  port: number;
  label: string;
  desc: string;
  pid: number | null;
}

export default function PortHealthToast() {
  const [zombiePorts, setZombiePorts] = useState<ZombiePort[]>([]);
  const [killing, setKilling] = useState<Set<number>>(new Set());
  const unlistenRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    // Listen for the zombie_alert event fired by the Rust startup cleanup pass.
    // When it fires, query full port status to get labels & PID info.
    listen<ZombieAlertPayload>('services:zombie_alert', async (event) => {
      const alertedPorts = new Set(event.payload.ports);
      if (alertedPorts.size === 0) return;

      try {
        const allStatuses = await invoke<PortStatus[]>('check_all_ports');
        const zombies: ZombiePort[] = allStatuses
          .filter(s => alertedPorts.has(s.port) && s.in_use)
          .map(s => ({ port: s.port, label: s.label, desc: s.desc, pid: s.pid ?? null }));

        if (zombies.length > 0) {
          // Log to console so the debug context buffer captures this event
          for (const z of zombies) {
            console.error(
              `[PortHealthToast] Port ${z.port} (${z.label}) is blocked by PID ${z.pid ?? 'unknown'} — ` +
              `a previous More AI session did not clean up. Use Kill & Clear to free it. ` +
              `Service: ${z.desc}`
            );
          }
          setZombiePorts(zombies);
        }
      } catch (e) {
        console.error('[PortHealthToast] Failed to fetch port statuses:', e);
        // Fallback: show minimal info for alerted ports
        const fallback: ZombiePort[] = [...alertedPorts].map(p => ({
          port: p,
          label: `Port ${p}`,
          desc: '',
          pid: null,
        }));
        setZombiePorts(fallback);
      }
    }).then(unlisten => {
      unlistenRef.current = unlisten;
    });

    return () => {
      unlistenRef.current?.();
    };
  }, []);

  const handleKill = async (port: number) => {
    setKilling(prev => new Set([...prev, port]));
    try {
      try {
        await invoke<void>('kill_port', { port });
      } catch (e) {
        // If the process was started by a prior session, fall through to force kill
        if (String(e).includes('not started by this More AI session')) {
          await invoke<void>('force_kill_managed_port', { port });
        } else {
          throw e;
        }
      }
      // Port cleared — remove it from the toast list
      setZombiePorts(prev => prev.filter(z => z.port !== port));
    } catch (e) {
      console.error(`[PortHealthToast] Failed to kill port ${port}:`, e);
    } finally {
      setKilling(prev => {
        const next = new Set(prev);
        next.delete(port);
        return next;
      });
    }
  };

  const handleDismiss = (port: number) => {
    setZombiePorts(prev => prev.filter(z => z.port !== port));
  };

  if (zombiePorts.length === 0) return null;

  return (
    <div className="port-health-toasts">
      {zombiePorts.map(({ port, label, desc, pid }) => (
        <div key={port} className="port-toast port-toast--zombie">
          <span className="port-toast-icon">🔒</span>
          <div className="port-toast-body">
            <span className="port-toast-title">{label} — port {port} still in use</span>
            <span className="port-toast-sub">
              {desc ? `${desc} — ` : ''}
              Previous session left PID {pid ?? '?'} running.
              Kill &amp; Clear will free the port so the service can restart.
            </span>
          </div>
          <button
            className="port-toast-btn"
            onClick={() => handleKill(port)}
            disabled={killing.has(port)}
            title={`Force-kill PID ${pid ?? '?'} holding port ${port}, then free the port`}
          >
            {killing.has(port) ? 'Clearing…' : 'Kill & Clear'}
          </button>
          <button
            className="port-toast-close"
            onClick={() => handleDismiss(port)}
            title="Dismiss — the port will stay blocked until you restart the app or kill the process manually"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
