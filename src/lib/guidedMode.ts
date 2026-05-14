// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';

const KEY = 'more_ai_guided_mode';

export function useGuidedMode() {
  const [guidedMode, setGuidedModeState] = useState<boolean>(() => {
    try { return localStorage.getItem(KEY) === 'true'; } catch { return false; }
  });

  useEffect(() => {
    try { localStorage.setItem(KEY, guidedMode ? 'true' : 'false'); } catch {}
  }, [guidedMode]);

  return { guidedMode, setGuidedMode: setGuidedModeState };
}

