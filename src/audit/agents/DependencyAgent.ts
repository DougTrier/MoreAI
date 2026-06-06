// Intentionally retained: Dormant audit framework components.
/**
 * DependencyAgent.ts
 * 
 * TASK-1002: Deterministic dependency analysis agent
 * Analyzes package dependencies, versions, vulnerabilities, and license compliance
 */

export interface DependencyFinding {
  id: string;
  type: 'outdated' | 'vulnerable' | 'duplicate' | 'missing' | 'deprecated' | 'license';
  severity: 'info' | 'warning' | 'critical';
  package: string;
  currentVersion?: string;
  latestVersion?: string;
  description: string;
  recommendation?: string;
  cveId?: string;
}

export interface DependencyReport {
  agentId: string;
  timestamp: number;
  findings: DependencyFinding[];
  metrics: {
    totalDependencies: number;
    outdatedCount: number;
    vulnerableCount: number;
    directDependencies: number;
    devDependencies: number;
  };
  dependencyTree: DependencyNode[];
}

export interface DependencyNode {
  name: string;
  version: string;
  type: 'direct' | 'dev' | 'transitive';
  dependencies: DependencyNode[];
  license?: string;
}

// AUD-HIGH-015 / Phase 11.6: bundled CVE snapshot as of 2026-05-31.
// These are real CVEs but may be outdated. Do NOT label findings as confirmed
// vulnerabilities without verifying against a current advisory feed.
// Status: heuristic — offline snapshot, not a live advisory feed.
const KNOWN_VULNERABLE_VERSIONS: Record<string, { version: string; cve: string; severity: 'warning' | 'critical' }[]> = {
  'axios': [
    { version: '<1.6.0', cve: 'CVE-2023-45857', severity: 'critical' },
  ],
  'vite': [
    { version: '<5.0.12', cve: 'CVE-2024-23331', severity: 'warning' },
  ],
  'follow-redirects': [
    { version: '<1.15.4', cve: 'CVE-2024-28849', severity: 'critical' },
  ],
};

/**
 * Deterministic Dependency Agent
 */
export class DependencyAgent {
  private findings: DependencyFinding[] = [];
  private findingCounter = 0;

  /**
   * Analyze project dependencies from package.json files
   */
  analyze(packageFiles: { path: string; content: string }[]): DependencyReport {
    this.reset();

    const allDeps: DependencyNode[] = [];

    for (const file of packageFiles) {
      try {
        const pkg = JSON.parse(file.content);
        const deps = this.extractDependencies(pkg);
        allDeps.push(...deps);
      } catch {
        console.warn(`[DependencyAgent] Failed to parse ${file.path}`);
      }
    }

    // Analyze each dependency
    for (const dep of allDeps) {
      this.analyzeDependency(dep);
    }

    // Check for duplicates
    this.detectDuplicates(allDeps);

    const directCount = allDeps.filter((d) => d.type === 'direct').length;
    const devCount = allDeps.filter((d) => d.type === 'dev').length;

    return {
      agentId: 'dependency-agent-v1',
      timestamp: Date.now(),
      findings: this.findings,
      metrics: {
        totalDependencies: allDeps.length,
        outdatedCount: this.findings.filter((f) => f.type === 'outdated').length,
        vulnerableCount: this.findings.filter((f) => f.type === 'vulnerable').length,
        directDependencies: directCount,
        devDependencies: devCount,
      },
      dependencyTree: allDeps,
    };
  }

  private reset(): void {
    this.findings = [];
    this.findingCounter = 0;
  }

  /**
   * Extract dependencies from package.json
   */
  private extractDependencies(pkg: Record<string, any>): DependencyNode[] {
    const nodes: DependencyNode[] = [];

    const addDeps = (
      deps: Record<string, string> | undefined,
      type: DependencyNode['type'],
    ) => {
      if (!deps) return;
      for (const [name, version] of Object.entries(deps)) {
        nodes.push({
          name,
          version: version.replace(/^[\^~]/, ''),
          type,
          dependencies: [],
          license: undefined,
        });
      }
    };

    addDeps(pkg.dependencies, 'direct');
    addDeps(pkg.devDependencies, 'dev');
    addDeps(pkg.peerDependencies, 'direct');

    return nodes;
  }

  /**
   * Analyze a single dependency
   */
  private analyzeDependency(dep: DependencyNode): void {
    // Check for known vulnerabilities
    const vulnInfo = KNOWN_VULNERABLE_VERSIONS[dep.name];
    if (vulnInfo) {
      for (const vuln of vulnInfo) {
        if (this.versionInRange(dep.version, vuln.version)) {
          this.addFinding({
            type: 'vulnerable',
            severity: vuln.severity,
            package: dep.name,
            currentVersion: dep.version,
            description: `Known vulnerability ${vuln.cve} affects ${dep.name} version ${dep.version}`,
            recommendation: `Upgrade to a patched version.`,
            cveId: vuln.cve,
          });
        }
      }
    }

    // Check for deprecated packages
    const DEPRECATED = ['request', 'moment', 'core-js@2', 'babel-eslint'];
    if (DEPRECATED.some((d) => d === dep.name || d.startsWith(dep.name))) {
      this.addFinding({
        type: 'deprecated',
        severity: 'warning',
        package: dep.name,
        currentVersion: dep.version,
        description: `${dep.name} is deprecated. Consider migrating to a maintained alternative.`,
        recommendation: `Research modern alternatives for ${dep.name}.`,
      });
    }
  }

  /**
   * Detect duplicate dependencies (same package, different versions)
   */
  private detectDuplicates(deps: DependencyNode[]): void {
    const seen = new Map<string, DependencyNode[]>();
    for (const dep of deps) {
      if (!seen.has(dep.name)) {
        seen.set(dep.name, []);
      }
      seen.get(dep.name)!.push(dep);
    }

    for (const [name, versions] of seen) {
      const uniqueVersions = new Set(versions.map((v) => v.version));
      if (uniqueVersions.size > 1) {
        this.addFinding({
          type: 'duplicate',
          severity: 'warning',
          package: name,
          description: `Multiple versions of ${name} found: ${[...uniqueVersions].join(', ')}`,
          recommendation: 'Consolidate to a single version to reduce bundle size.',
        });
      }
    }
  }

  /**
   * Simple semver range check
   */
  private versionInRange(version: string, range: string): boolean {
    if (range.startsWith('<=')) return this.compareVersions(version, range.slice(2)) <= 0;
    if (range.startsWith('<')) return this.compareVersions(version, range.slice(1)) < 0;
    if (range.startsWith('>=')) return this.compareVersions(version, range.slice(2)) >= 0;
    if (range.startsWith('>')) return this.compareVersions(version, range.slice(1)) > 0;
    return version === range;
  }

  private compareVersions(a: string, b: string): number {
    const partsA = a.split('.').map(Number);
    const partsB = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if ((partsA[i] || 0) > (partsB[i] || 0)) return 1;
      if ((partsA[i] || 0) < (partsB[i] || 0)) return -1;
    }
    return 0;
  }

  private addFinding(finding: Omit<DependencyFinding, 'id'>): void {
    this.findings.push({
      ...finding,
      id: `dep-${++this.findingCounter}`,
    });
  }
}
