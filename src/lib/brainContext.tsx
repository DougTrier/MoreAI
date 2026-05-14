// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
// Central Brain context — shared state and action bus across all tabs.

import { createContext, useContext, useRef, useCallback, useEffect, ReactNode } from 'react';

export type BrainAction =
  | { type: 'navigate'; tab: string }
  | { type: 'music:generate'; prompt: string }
  | { type: 'chat:continue' }
  | { type: 'ide:continue' }
  | { type: 'chat:send'; prompt: string };

interface BrainContextValue {
  reportTabContext: (tab: string, summary: string) => void;
  buildContextString: () => string;
  subscribeToActions: (handler: (action: BrainAction) => void) => () => void;
  dispatchAction: (action: BrainAction) => void;
}

const BrainCtx = createContext<BrainContextValue | null>(null);

export function BrainProvider({ children }: { children: ReactNode }) {
  const tabContexts = useRef<Map<string, string>>(new Map());
  const actionHandlers = useRef<Set<(action: BrainAction) => void>>(new Set());

  const reportTabContext = useCallback((tab: string, summary: string) => {
    tabContexts.current.set(tab, summary);
  }, []);

  const buildContextString = useCallback(() => {
    if (tabContexts.current.size === 0) return '';
    const lines = Array.from(tabContexts.current.entries())
      .map(([tab, summary]) => `[${tab}]: ${summary}`)
      .join('\n');
    return `Current application state across all tabs:\n${lines}`;
  }, []);

  const dispatchAction = useCallback((action: BrainAction) => {
    actionHandlers.current.forEach(h => h(action));
  }, []);

  const subscribeToActions = useCallback((handler: (action: BrainAction) => void) => {
    actionHandlers.current.add(handler);
    return () => actionHandlers.current.delete(handler);
  }, []);

  return (
    <BrainCtx.Provider value={{ reportTabContext, buildContextString, subscribeToActions, dispatchAction }}>
      {children}
    </BrainCtx.Provider>
  );
}

export function useBrain() {
  const ctx = useContext(BrainCtx);
  if (!ctx) throw new Error('useBrain must be used within BrainProvider');
  return ctx;
}

export function useBrainAction(handler: (action: BrainAction) => void) {
  const { subscribeToActions } = useBrain();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => subscribeToActions(a => handlerRef.current(a)), [subscribeToActions]);
}

