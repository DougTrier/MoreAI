import { invoke } from '@tauri-apps/api/core';

type BeeTtsHeaders = Record<string, string>;

let cachedHeaders: Promise<BeeTtsHeaders> | null = null;

export async function beeTtsAuthHeaders(): Promise<BeeTtsHeaders> {
  if (!cachedHeaders) {
    cachedHeaders = invoke<BeeTtsHeaders>('bee_tts_auth_headers').catch((error) => {
      cachedHeaders = null;
      throw error;
    });
  }
  return cachedHeaders;
}

export async function beeTtsJsonHeaders(): Promise<BeeTtsHeaders> {
  return {
    ...(await beeTtsAuthHeaders()),
    'Content-Type': 'application/json',
  };
}
