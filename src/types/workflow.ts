// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/** Shared workflow preference types — used by WorkflowPrefsPanel and ChatWorkspace. */

export type RoutingMode  = 'auto' | 'manual';
export type TaskIntent   = 'code' | 'write' | 'analyze' | 'research' | 'create' | 'chat' | null;
export type TaskPriority = 'balanced' | 'cheapest' | 'best_quality' | 'fastest' | 'private';

export interface WorkflowPrefs {
  routingMode:   RoutingMode;
  taskIntent:    TaskIntent;
  taskPriority:  TaskPriority;
  activeModules: Set<string>;
}

