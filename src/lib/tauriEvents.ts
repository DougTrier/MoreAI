// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import {
  emit as tauriEmit,
  listen as tauriListen,
  type UnlistenFn,
} from '@tauri-apps/api/event';

export type { UnlistenFn } from '@tauri-apps/api/event';

type TauriEvent<T> = { payload: T };

function canUseTauriEvents(): boolean {
  const host = globalThis as typeof globalThis & {
    __TAURI_INTERNALS__?: { transformCallback?: unknown };
  };
  return typeof host.__TAURI_INTERNALS__?.transformCallback === 'function';
}

export function canUseTauriInvoke(): boolean {
  const host = globalThis as typeof globalThis & {
    __TAURI_INTERNALS__?: { invoke?: unknown };
  };
  return typeof host.__TAURI_INTERNALS__?.invoke === 'function';
}

export function listen<T = unknown>(
  event: string,
  handler: (event: TauriEvent<T>) => void
): Promise<UnlistenFn> {
  if (!canUseTauriEvents()) return Promise.resolve(() => {});
  return tauriListen<T>(event, handler as any);
}

export function emit<T = unknown>(event: string, payload?: T): Promise<void> {
  if (!canUseTauriEvents()) return Promise.resolve();
  return tauriEmit(event, payload);
}
