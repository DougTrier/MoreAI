// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { createContext, useContext, useState, type ReactNode } from 'react';

export type UIContextId =
  | 'chat' | 'ide' | 'music' | 'voice'
  | 'workflow' | 'skills' | 'ai' | 'metrics'
  | 'openrouter' | 'settings' | 'manual';

interface UIContextValue {
  uiContext: UIContextId;
  setUIContext: (ctx: UIContextId) => void;
}

const UICtx = createContext<UIContextValue>({
  uiContext: 'chat',
  setUIContext: () => {},
});

export function UIContextProvider({ children }: { children: ReactNode }) {
  const [uiContext, setUIContext] = useState<UIContextId>('chat');
  return <UICtx.Provider value={{ uiContext, setUIContext }}>{children}</UICtx.Provider>;
}

export function useUIContext() {
  return useContext(UICtx);
}

// Declarative header-control visibility rules — single source of truth
// Controls that are irrelevant to the current mode are hidden, not removed.
export const SHOW_WORKFLOW_PREFS: UIContextId[] = ['chat', 'workflow', 'skills'];
export const SHOW_OLLAMA_TOGGLE:  UIContextId[] = ['chat', 'ide', 'music', 'voice', 'workflow', 'skills'];

