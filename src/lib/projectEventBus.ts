// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { emit, listen } from '@tauri-apps/api/event';

export type ProjectEventName =
  | 'project:switched'
  | 'asset:ready'
  | 'music:track:generated';

export interface ProjectEventPayload<T = any> {
  projectId: string;
  timestamp: number;
  data: T;
}

export const projectEventBus = {
  async emit<T>(eventName: ProjectEventName, projectId: string, data: T) {
    const payload: ProjectEventPayload<T> = {
      projectId,
      timestamp: Date.now(),
      data
    };
    await emit(eventName, payload);
  },

  async subscribe<T>(
    eventName: ProjectEventName, 
    activeProjectId: string,
    callback: (data: T) => void
  ) {
    return listen<ProjectEventPayload<T>>(eventName, (event) => {
      // Only fire callback if the event belongs to the currently active project
      if (event.payload.projectId === activeProjectId) {
        callback(event.payload.data);
      }
    });
  }
};
