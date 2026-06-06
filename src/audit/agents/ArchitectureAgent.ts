// Intentionally retained: Dormant audit framework components.
/**
 * ArchitectureAgent.ts
 * 
 * TASK-1002: Deterministic architecture analysis agent
 * Analyzes file structure, component hierarchy, and architectural patterns
 */

export interface ArchitectureFinding {
  id: string;
  type: 'pattern' | 'anti_pattern' | 'suggestion' | 'metric';
  severity: 'info' | 'warning' | 'critical';
  file: string;
  line?: number;
  description: string;
  recommendation?: string;
}

export interface ArchitectureReport {
  agentId: string;
  timestamp: number;
  filesAnalyzed: number;
  findings: ArchitectureFinding[];
  metrics: {
    totalComponents: number;
    maxComponentDepth: number;
    circularDependencyCount: number;
    averageFileSize: number;
    largestFiles: { path: string; size: number }[];
  };
  componentTree: ComponentNode[];
  dependencyGraph: DependencyEdge[];
}

export interface ComponentNode {
  path: string;
  name: string;
  type: 'component' | 'page' | 'utility' | 'service' | 'hook' | 'unknown';
  children: ComponentNode[];
  imports: string[];
  depth: number;
}

export interface DependencyEdge {
  from: string;
  to: string;
  type: 'direct' | 'lazy' | 'conditional';
}

/**
 * Deterministic Architecture Agent
 * Analyzes the codebase structure without AI randomness
 */
export class ArchitectureAgent {
  private findings: ArchitectureFinding[] = [];
  private componentTree: ComponentNode[] = [];
  private dependencyEdges: DependencyEdge[] = [];
  private findingCounter = 0;

  /**
   * Analyze a set of files for architectural insights
   */
  analyze(files: { path: string; content: string; imports: string[] }[]): ArchitectureReport {
    this.reset();

    for (const file of files) {
      this.analyzeFile(file);
    }

    this.detectCircularDependencies(files);
    this.computeMetrics(files);
    this.buildComponentTree(files);

    return {
      agentId: 'architecture-agent-v1',
      timestamp: Date.now(),
      filesAnalyzed: files.length,
      findings: this.findings,
      metrics: this.computeMetrics(files),
      componentTree: this.componentTree,
      dependencyGraph: this.dependencyEdges,
    };
  }

  private reset(): void {
    this.findings = [];
    this.componentTree = [];
    this.dependencyEdges = [];
    this.findingCounter = 0;
  }

  /**
   * Analyze a single file
   */
  private analyzeFile(file: { path: string; content: string; imports: string[] }): void {
    const path = file.path;
    const content = file.content;
    const lines = content.split('\n');

    // Check file size
    if (lines.length > 500) {
      this.addFinding({
        type: 'anti_pattern',
        severity: 'warning',
        file: path,
        description: `Large file detected: ${lines.length} lines. Consider splitting into smaller modules.`,
        recommendation: 'Extract sub-components or utilities into separate files.',
      });
    }

    if (lines.length > 1000) {
      this.addFinding({
        type: 'anti_pattern',
        severity: 'critical',
        file: path,
        description: `Very large file: ${lines.length} lines. High risk of maintenance burden.`,
        recommendation: 'Immediate refactoring recommended. Split into multiple focused modules.',
      });
    }

    // Check import count
    if (file.imports.length > 20) {
      this.addFinding({
        type: 'metric',
        severity: 'warning',
        file: path,
        description: `High import count: ${file.imports.length}. Possible violation of Single Responsibility Principle.`,
        recommendation: 'Consider if this module has too many responsibilities.',
      });
    }

    // Check for barrel file patterns (index.ts files with only re-exports)
    const isIndexFile = path.endsWith('/index.ts') || path.endsWith('/index.tsx');
    if (isIndexFile) {
      const hasOnlyReExports = lines.every(
        (line) =>
          line.trim() === '' ||
          line.trim().startsWith('//') ||
          line.trim().startsWith('export') ||
          line.trim().startsWith('import'),
      );
      if (hasOnlyReExports) {
        this.addFinding({
          type: 'pattern',
          severity: 'info',
          file: path,
          description: 'Barrel export file detected. Good practice for clean public API.',
        });
      }
    }

    // Detect component type
    const componentType = this.classifyComponentType(path, content);
    const node: ComponentNode = {
      path,
      name: path.split('/').pop()?.replace(/\.\w+$/, '') || path,
      type: componentType,
      children: [],
      imports: file.imports,
      depth: path.split('/').length,
    };
    this.componentTree.push(node);

    // Build dependency edges
    for (const imp of file.imports) {
      this.dependencyEdges.push({
        from: path,
        to: imp,
        type: 'direct',
      });
    }

    // Detect dynamic imports (lazy loading)
    const dynamicImportRegex = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = dynamicImportRegex.exec(content)) !== null) {
      // Add lazy edge
      const existingEdge = this.dependencyEdges.find(
        (e) => e.from === path && e.to === match![1],
      );
      if (existingEdge) {
        existingEdge.type = 'lazy';
      }
    }
  }

  /**
   * Classify the type of component based on path and content
   */
  private classifyComponentType(
    path: string,
    content: string,
  ): ComponentNode['type'] {
    if (path.includes('/components/') || path.includes('.tsx')) {
      if (content.includes('export default function') || content.includes('export const')) {
        return 'component';
      }
    }
    if (path.includes('/pages/') || path.includes('/views/')) {
      return 'page';
    }
    if (path.includes('/hooks/') || content.includes('useState') || content.includes('useEffect')) {
      return 'hook';
    }
    if (path.includes('/services/') || path.includes('/api/')) {
      return 'service';
    }
    if (path.includes('/utils/') || path.includes('/helpers/') || path.includes('/lib/')) {
      return 'utility';
    }
    return 'unknown';
  }

  /**
   * Detect circular dependencies in the import graph
   */
  private detectCircularDependencies(
    files: { path: string; imports: string[] }[],
  ): void {
    const adjacency: Map<string, string[]> = new Map();
    for (const file of files) {
      adjacency.set(file.path, file.imports);
    }

    const visited = new Set<string>();
    const recStack = new Set<string>();

    const dfs = (node: string): boolean => {
      visited.add(node);
      recStack.add(node);

      const neighbors = adjacency.get(node) || [];
      for (const neighbor of neighbors) {
        if (!visited.has(neighbor)) {
          if (dfs(neighbor)) return true;
        } else if (recStack.has(neighbor)) {
          this.addFinding({
            type: 'anti_pattern',
            severity: 'critical',
            file: node,
            description: `Circular dependency detected involving ${node} -> ${neighbor}`,
            recommendation: 'Break the circular dependency by extracting shared logic or using dependency inversion.',
          });
          return true;
        }
      }

      recStack.delete(node);
      return false;
    };

    for (const file of files) {
      if (!visited.has(file.path)) {
        dfs(file.path);
      }
    }
  }

  /**
   * Build a hierarchical component tree from the flat list
   */
  private buildComponentTree(
    _files: { path: string; content: string; imports: string[] }[],
  ): void {
    // Sort by depth for hierarchical view
    this.componentTree.sort((a, b) => a.depth - b.depth);
  }

  /**
   * Compute architectural metrics
   */
  private computeMetrics(
    files: { path: string; content: string; imports: string[] }[],
  ): ArchitectureReport['metrics'] {
    const sizes = files.map((f) => ({
      path: f.path,
      size: f.content.split('\n').length,
    }));

    sizes.sort((a, b) => b.size - a.size);

    return {
      totalComponents: files.length,
      maxComponentDepth: Math.max(
        ...files.map((f) => f.path.split('/').length),
      ),
      circularDependencyCount: this.findings.filter(
        (f) => f.description.includes('Circular dependency'),
      ).length,
      averageFileSize: Math.round(
        sizes.reduce((sum, s) => sum + s.size, 0) / (sizes.length || 1),
      ),
      largestFiles: sizes.slice(0, 10),
    };
  }

  private addFinding(finding: Omit<ArchitectureFinding, 'id'>): void {
    this.findings.push({
      ...finding,
      id: `arch-${++this.findingCounter}`,
    });
  }
}
