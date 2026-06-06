// Intentionally retained: Dormant audit framework components.
/**
 * AuditPipeline.ts
 * 
 * TASK-1001: Recursive audit pipeline with incremental scanning,
 * depth-limited recursion, and a lightweight planner.
 * 
 * Self-Audit Capability for More AI by Trier OS
 */

export interface AuditConfig {
  /** Maximum recursion depth (prevents infinite descent) */
  maxDepth: number;
  /** File patterns to include in scan */
  includePatterns: string[];
  /** File patterns to exclude */
  excludePatterns: string[];
  /** Whether to use incremental scanning (skip unchanged files) */
  incremental: boolean;
  /** Batch size for processing files */
  batchSize: number;
  /** Timeout per file in ms */
  perFileTimeoutMs: number;
  /** Total audit timeout in ms */
  totalTimeoutMs: number;
}

export interface AuditContext {
  /** Current recursion depth */
  depth: number;
  /** Files discovered at this depth level */
  discoveredFiles: string[];
  /** Parent file that led to this context (for import tracing) */
  parentFile?: string;
  /** Reason this context was created */
  trigger: 'root' | 'import' | 'reference' | 'dependency';
}

export interface ScannedFile {
  path: string;
  hash: string;
  imports: string[];
  exports: string[];
  dependencies: string[];
  references: string[];
  content: string;
  language: string;
  sizeBytes: number;
  lastModified: number;
}

export interface FileHashCache {
  [filePath: string]: {
    hash: string;
    lastScanned: number;
  };
}

export interface IncrementalScanResult {
  /** Files that need processing (new or changed) */
  changed: ScannedFile[];
  /** Files that are unchanged since last scan */
  unchanged: string[];
  /** Files that were removed since last scan */
  removed: string[];
}

export interface AuditPlannerStep {
  id: string;
  type: 'scan' | 'analyze' | 'report' | 'synthesize';
  agent: string;
  input: string[];
  config: Record<string, unknown>;
}

export interface AuditPlan {
  id: string;
  steps: AuditPlannerStep[];
  estimatedCost: number;
  depth: number;
  createdAt: number;
}

/**
 * Lightweight Audit Planner
 * Plans the audit steps based on discovered files and configuration
 */
export class AuditPlanner {
  private plan: AuditPlan;
  private stepCounter: number = 0;

  constructor(planId: string) {
    this.plan = {
      id: planId,
      steps: [],
      estimatedCost: 0,
      depth: 0,
      createdAt: Date.now(),
    };
  }

  /**
   * Add a scanning step for a batch of files
   */
  addScanStep(files: string[], depth: number): string {
    const stepId = `scan-${++this.stepCounter}-d${depth}`;
    this.plan.steps.push({
      id: stepId,
      type: 'scan',
      agent: 'scanner',
      input: files,
      config: { depth, incremental: true },
    });
    return stepId;
  }

  /**
   * Add an analysis step using a specific agent
   */
  addAnalysisStep(
    agent: 'architecture' | 'dependencies' | 'quality' | 'docs',
    inputFiles: string[],
  ): string {
    const stepId = `analyze-${agent}-${++this.stepCounter}`;
    this.plan.steps.push({
      id: stepId,
      type: 'analyze',
      agent,
      input: inputFiles,
      config: {},
    });
    return stepId;
  }

  /**
   * Add a synthesis step to combine agent outputs
   */
  addSynthesisStep(previousStepIds: string[]): string {
    const stepId = `synthesize-${++this.stepCounter}`;
    this.plan.steps.push({
      id: stepId,
      type: 'synthesize',
      agent: 'synthesizer',
      input: previousStepIds,
      config: {},
    });
    return stepId;
  }

  /**
   * Estimate the total cost of the audit plan
   */
  estimateCost(tokenCostPerStep: number): number {
    this.plan.estimatedCost = this.plan.steps.length * tokenCostPerStep;
    return this.plan.estimatedCost;
  }

  getPlan(): AuditPlan {
    return { ...this.plan };
  }
}

/**
 * File Scanner with incremental support
 * Scans files and detects changes using content hashing
 */
export class IncrementalScanner {
  private hashCache: FileHashCache = {};

  constructor(config: AuditConfig, previousCache?: FileHashCache) {
    void config; // accepted but not stored — reserved for future timeout enforcement
    if (previousCache) {
      this.hashCache = { ...previousCache };
    }
  }

  /**
   * Compute a simple hash for a file's content
   * (In production, use a proper hashing library)
   */
  private hashContent(content: string): string {
    let hash = 0;
    for (let i = 0; i < content.length; i++) {
      const char = content.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash |= 0; // Convert to 32-bit integer
    }
    return hash.toString(16);
  }

  /**
   * Determine which files need processing based on hash comparison
   */
  compareWithCache(
    currentFiles: { path: string; content: string; lastModified: number }[],
  ): IncrementalScanResult {
    const result: IncrementalScanResult = {
      changed: [],
      unchanged: [],
      removed: [],
    };

    const currentPaths = new Set(currentFiles.map((f) => f.path));

    // Detect removed files
    for (const cachedPath of Object.keys(this.hashCache)) {
      if (!currentPaths.has(cachedPath)) {
        result.removed.push(cachedPath);
        delete this.hashCache[cachedPath];
      }
    }

    // Detect changed and unchanged files
    for (const file of currentFiles) {
      const newHash = this.hashContent(file.content);
      const cached = this.hashCache[file.path];

      if (!cached || cached.hash !== newHash) {
        // New or changed file
        this.hashCache[file.path] = {
          hash: newHash,
          lastScanned: Date.now(),
        };
        result.changed.push({
          path: file.path,
          hash: newHash,
          imports: this.extractImports(file.content),
          exports: [],
          dependencies: [],
          references: [],
          content: file.content,
          language: this.detectLanguage(file.path),
          sizeBytes: file.content.length,
          lastModified: file.lastModified,
        });
      } else {
        result.unchanged.push(file.path);
      }
    }

    return result;
  }

  /**
   * Extract import statements from file content
   * (Simplified regex-based extraction; real AST parsing in Phase 3)
   */
  extractImports(content: string): string[] {
    const imports: string[] = [];
    // Match ES module imports
    const esImportRegex = /import\s+(?:(?:\{[^}]*\}|[\w*]+(?:\s*,\s*\{[^}]*\})?)\s+from\s+)?['"]([^'"]+)['"]/g;
    let match;
    while ((match = esImportRegex.exec(content)) !== null) {
      imports.push(match[1]);
    }
    // Match require() calls
    const requireRegex = /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((match = requireRegex.exec(content)) !== null) {
      imports.push(match[1]);
    }
    // Match dynamic imports
    const dynamicImportRegex = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((match = dynamicImportRegex.exec(content)) !== null) {
      imports.push(match[1]);
    }
    return [...new Set(imports)]; // Deduplicate
  }

  /**
   * Detect file language from extension
   */
  detectLanguage(filePath: string): string {
    const ext = filePath.split('.').pop()?.toLowerCase();
    const map: Record<string, string> = {
      ts: 'typescript',
      tsx: 'typescript-react',
      js: 'javascript',
      jsx: 'javascript-react',
      rs: 'rust',
      css: 'css',
      scss: 'scss',
      json: 'json',
      yaml: 'yaml',
      yml: 'yaml',
      md: 'markdown',
      sql: 'sql',
      toml: 'toml',
      html: 'html',
      svg: 'svg',
    };
    return map[ext || ''] || 'unknown';
  }

  getHashCache(): FileHashCache {
    return { ...this.hashCache };
  }
}

/**
 * Recursive Audit Pipeline
 * Core engine that drives the self-audit process with depth-limited recursion
 */
export class RecursiveAuditPipeline {
  private scanner: IncrementalScanner;
  private planner: AuditPlanner;
  private visitedFiles: Set<string> = new Set();
  private maxDepth: number;
  private depthResults: Map<number, IncrementalScanResult> = new Map();

  private config: AuditConfig;
  private cancelled = false;

  constructor(
    config: AuditConfig,
    previousCache?: FileHashCache,
  ) {
    this.config = config;
    this.maxDepth = config.maxDepth;
    this.scanner = new IncrementalScanner(config, previousCache);
    this.planner = new AuditPlanner(`audit-${Date.now()}`);
  }

  /** Phase 11.3: cancel the audit at the next depth checkpoint. */
  cancel(): void { this.cancelled = true; }

  /**
   * Start the recursive audit from a root set of files
   */
  async audit(rootFiles: { path: string; content: string; lastModified: number }[]): Promise<{
    plan: AuditPlan;
    results: Map<number, IncrementalScanResult>;
    hashCache: FileHashCache;
    totalFilesProcessed: number;
  }> {
    // Phase 11.3: enforce totalTimeoutMs — abort at the next depth checkpoint.
    const startTime = Date.now();
    const isTimedOut = () =>
      this.config.totalTimeoutMs > 0 && Date.now() - startTime > this.config.totalTimeoutMs;

    // Phase 11.3: apply include/exclude patterns to root files.
    const matchesConfig = (path: string): boolean => {
      const inc = this.config.includePatterns;
      const exc = this.config.excludePatterns;
      const included = inc.length === 0 || inc.some(p => path.includes(p.replace('**/', '').replace('*', '')));
      const excluded = exc.some(p => path.includes(p.replace('**/', '').replace('*', '')));
      return included && !excluded;
    };
    const filteredRoot = rootFiles.filter(f => matchesConfig(f.path));

    // Phase 11.2: mark root files visited so they don't appear in totals twice.
    filteredRoot.forEach((f) => this.visitedFiles.add(f.path));
    // Depth 0: Root scan
    await this.scanAtDepth(0, filteredRoot);

    // Recursively discover imports up to maxDepth
    for (let depth = 1; depth <= this.maxDepth; depth++) {
      // Phase 11.3: check cancellation and total timeout at each depth checkpoint.
      if (this.cancelled) {
        console.log(`[AuditPipeline] Cancelled at depth ${depth}`);
        break;
      }
      if (isTimedOut()) {
        console.log(`[AuditPipeline] Total timeout reached at depth ${depth}`);
        break;
      }

      const parentFiles = this.collectDiscoveredImports(depth - 1);
      const unvisitedFiles = parentFiles
        .filter((f) => !this.visitedFiles.has(f))
        .filter((f) => matchesConfig(f));  // apply patterns to discovered imports too

      if (unvisitedFiles.length === 0) {
        console.log(`[AuditPipeline] No new files at depth ${depth}, stopping recursion`);
        break;
      }

      // Mark as visited to prevent re-processing
      unvisitedFiles.forEach((f) => this.visitedFiles.add(f));

      // Phase 11.2: read actual file content via Tauri fs plugin.
      const { readTextFile } = await import('@tauri-apps/plugin-fs');
      const filesToScan = await Promise.all(
        unvisitedFiles.map(async (path) => {
          let content = '';
          try { content = await readTextFile(path); } catch { /* skip unreadable */ }
          return { path, content, lastModified: Date.now() };
        })
      );

      await this.scanAtDepth(depth, filesToScan);
    }

    const totalFiles = Array.from(this.visitedFiles).length;

    return {
      plan: this.planner.getPlan(),
      results: this.depthResults,
      hashCache: this.scanner.getHashCache(),
      totalFilesProcessed: totalFiles,
    };
  }

  /**
   * Scan files at a specific depth level
   */
  private async scanAtDepth(
    depth: number,
    files: { path: string; content: string; lastModified: number }[],
  ): Promise<void> {
    console.log(`[AuditPipeline] Scanning depth ${depth}: ${files.length} files`);

    const scanResult = this.scanner.compareWithCache(files);
    this.depthResults.set(depth, scanResult);

    // Plan scan step
    const scanFiles = scanResult.changed.map((f) => f.path);
    if (scanFiles.length > 0) {
      this.planner.addScanStep(scanFiles, depth);
    }

    // For changed files, plan analysis steps
    if (scanResult.changed.length > 0) {
      const changedPaths = scanResult.changed.map((f) => f.path);

      // TASK-1002: Assign to specialized agents
      this.planner.addAnalysisStep('architecture', changedPaths);
      this.planner.addAnalysisStep('dependencies', changedPaths);
      this.planner.addAnalysisStep('quality', changedPaths);
      this.planner.addAnalysisStep('docs', changedPaths);

      // Add synthesis step
      this.planner.addSynthesisStep([
        `analyze-architecture-${depth}`,
        `analyze-dependencies-${depth}`,
        `analyze-quality-${depth}`,
        `analyze-docs-${depth}`,
      ]);
    }
  }

  /**
   * Collect all discovered imports from the previous depth level
   */
  private collectDiscoveredImports(depth: number): string[] {
    const result = this.depthResults.get(depth);
    if (!result) return [];

    const allImports: string[] = [];
    for (const file of result.changed) {
      allImports.push(...file.imports);
    }
    return [...new Set(allImports)];
  }
}

/**
 * Factory function to create a default audit configuration
 */
export function createDefaultAuditConfig(): AuditConfig {
  return {
    maxDepth: 3,
    includePatterns: [
      'src/**/*.ts',
      'src/**/*.tsx',
      'src/**/*.js',
      'src/**/*.jsx',
      'src/**/*.css',
      '**/*.rs',
      '**/*.toml',
    ],
    excludePatterns: [
      'node_modules/**',
      'dist/**',
      'target/**',
      '.git/**',
      'playwright-report/**',
    ],
    incremental: true,
    batchSize: 20,
    perFileTimeoutMs: 30000,
    totalTimeoutMs: 600000, // 10 minutes
  };
}
