// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { createContext, useContext, useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface ProjectRecord {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

interface ProjectContextValue {
  activeProjectId: string;
  setActiveProjectId: (id: string) => void;
  projects: ProjectRecord[];
  refreshProjects: () => Promise<void>;
  createProject: (name: string, description?: string) => Promise<void>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { children: React.ReactNode }) {
  const [activeProjectId, setActiveProjectId] = useState<string>('default-project-uuid-0000-000000000000');
  const [projects, setProjects] = useState<ProjectRecord[]>([]);

  const refreshProjects = async () => {
    try {
      const result = await invoke<ProjectRecord[]>('list_projects');
      setProjects(result);
    } catch (e) {
      console.error('Failed to load projects:', e);
    }
  };

  const createProject = async (name: string, description?: string) => {
    try {
      const p = await invoke<ProjectRecord>('create_project', { name, description });
      await refreshProjects();
      setActiveProjectId(p.id);
    } catch (e) {
      console.error('Failed to create project:', e);
      throw e;
    }
  };

  useEffect(() => {
    refreshProjects();
    const unl = listen('project:updated', () => refreshProjects());
    return () => { unl.then(f => f()); };
  }, []);

  return (
    <ProjectContext.Provider value={{
      activeProjectId,
      setActiveProjectId,
      projects,
      refreshProjects,
      createProject,
    }}>
      {children}
    </ProjectContext.Provider>
  );
}

export function useProject() {
  const ctx = useContext(ProjectContext);
  if (!ctx) throw new Error('useProject must be used within ProjectProvider');
  return ctx;
}
