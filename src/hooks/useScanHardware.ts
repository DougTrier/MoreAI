// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * useScanHardware.ts — Easy Button Hardware Scan Hook
 * ====================================================
 * React hook for the Easy Button / Auto-Swarm hardware scan.
 * Invokes the scan_hardware Tauri command on mount (if no cached
 * profile) and exposes a rescan() function for on-demand refresh.
 *
 * -- TAURI COMMANDS USED --
 *   scan_hardware   — reads GPU/RAM/CPU/disk, writes system_profiles row
 *
 * -- EXPORTS --
 *   useScanHardware() → { profile, scanning, error, rescan }
 *
 * -- GOVERNANCE --
 *   AI-1:  No provider logic here — pure hardware data only.
 *   AI-2:  No polling — single invoke on mount + explicit rescan().
 *   AI-6:  No API keys involved.
 *   AI-13: Fully offline — scan_hardware never calls the network.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';

// ─── Types ───────────────────────────────────────────────────────────────────

/** Mirrors the Rust SystemProfile struct in hardware_scan.rs exactly. */
export interface SystemProfile {
  id: number | null;
  vram_total_mb: number;
  vram_available_mb: number;
  ram_total_mb: number;
  cpu_cores: number;
  disk_free_gb: number;
  has_gpu: boolean;
  gpu_name: string | null;
  scanned_at: string;
}

export interface UseScanHardwareResult {
  /** The most recent hardware profile, or null before first scan completes. */
  profile: SystemProfile | null;
  /** True while the hardware scan Tauri command is in flight. */
  scanning: boolean;
  /** Plain-English error message, or null when the last scan succeeded. */
  error: string | null;
  /** Force a fresh hardware scan regardless of any cached profile. */
  rescan: () => void;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * Scans the local hardware via Tauri on first mount (if no profile yet),
 * then exposes the result and a rescan function.
 *
 * @param autoScan - If true (default), runs a scan automatically on mount.
 *                   Pass false when you want manual-only scanning.
 */
export function useScanHardware(autoScan = true): UseScanHardwareResult {
  const [profile, setProfile] = useState<SystemProfile | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guard against calling the scan twice on strict-mode double-mount
  const hasScanedRef = useRef(false);

  const runScan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const result = await invoke<SystemProfile>('scan_hardware');
      setProfile(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  }, []);

  // Auto-scan on mount when no profile is cached (AI-2: no polling)
  useEffect(() => {
    if (!autoScan) return;
    if (hasScanedRef.current) return;
    if (profile !== null) return;
    hasScanedRef.current = true;
    runScan();
  }, [autoScan, profile, runScan]);

  return {
    profile,
    scanning,
    error,
    rescan: runScan,
  };
}
