// Intentionally retained: Dormant audit framework components.
/**
 * AuditOrchestrator.ts
 * 
 * TASK-1003: Integrate with existing Swarm and Orchestra tabs
 * for task dispatch and synthesis.
 * 
 * This orchestrator dispatches audit subtasks to the Swarm and Orchestra
 * systems, collecting results and synthesizing the final report.
 */

import { RecursiveAuditPipeline, createDefaultAuditConfig, AuditConfig } from './AuditPipeline';
import { ArchitectureAgent, ArchitectureReport } from './agents/ArchitectureAgent';
import { DependencyAgent, DependencyReport } from './agents/DependencyAgent';
import { QualityAgent, QualityReport } from './agents/QualityAgent';
import { DocsAgent, DocsReport } from './agents/DocsAgent';
import { AuditDatabase, getAuditDatabase } from './AuditDatabase';

export interface AuditTask {
  id: string;
  type: 'scan' | 'architecture' | 'dependencies' | 'quality' | 'docs' | 'synthesis';
  files: string[];
  config: Record<string, unknown>;
}

export interface AuditSynthesisResult {
  id: string;
  timestamp: number;
  totalFiles: number;
  totalFindings: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  reports: {
    architecture?: ArchitectureReport;
    dependencies?: DependencyReport;
    quality?: QualityReport;
    docs?: DocsReport;
  };
  summary: string;
  hotspots: HotspotLocation[];
  recommendations: string[];
}

export interface HotspotLocation {
  file: string;
  severity: 'critical' | 'warning';
  findingCount: number;
  categories: string[];
}

/**
 * Audit Orchestrator
 * Coordinates the full audit workflow across multiple agents
 */
export class AuditOrchestrator {
  private pipeline: RecursiveAuditPipeline;
  private db: AuditDatabase;
  private config: AuditConfig;

  constructor(config?: Partial<AuditConfig>) {
    this.config = { ...createDefaultAuditConfig(), ...config };
    this.pipeline = new RecursiveAuditPipeline(this.config);
    this.db = getAuditDatabase();
  }

  /**
   * Run a complete audit
   */
  async runAudit(
    rootFiles: { path: string; content: string; lastModified: number }[],
  ): Promise<AuditSynthesisResult> {
    const runId = `audit-${Date.now()}`;
    console.debug(`[AuditOrchestrator] Starting audit run: ${runId}`);

    // Create audit run record
    await this.db.createAuditRun({
      id: runId,
      startedAt: Date.now(),
      config: JSON.stringify(this.config),
      totalFiles: rootFiles.length,
      maxDepth: this.config.maxDepth,
      findingCount: 0,
    });

    try {
      // Step 1: Recursive scan
      console.debug('[AuditOrchestrator] Phase 1: Recursive scanning...');
      const scanResult = await this.pipeline.audit(rootFiles);

      // Flatten all discovered files
      const allFiles: { path: string; content: string; imports: string[] }[] = [];
      for (const [, result] of scanResult.results) {
        for (const file of result.changed) {
          allFiles.push({
            path: file.path,
            content: file.content,
            imports: file.imports,
          });
        }
      }

      console.debug(`[AuditOrchestrator] Scanned ${allFiles.length} files across ${scanResult.results.size} depth levels`);

      // Step 2: Dispatch to specialized agents (TASK-1002)
      console.debug('[AuditOrchestrator] Phase 2: Agent analysis...');

      const [archReport, depReport, qualityReport, docsReport] = await Promise.all([
        this.runArchitectureAgent(allFiles),
        this.runDependencyAgent(allFiles),
        this.runQualityAgent(allFiles),
        this.runDocsAgent(allFiles),
      ]);

      // Step 3: Persist results (TASK-1004)
      console.debug('[AuditOrchestrator] Phase 3: Persisting results...');
      await this.persistResults(runId, archReport, depReport, qualityReport, docsReport);

      // Step 4: Synthesize final report
      console.debug('[AuditOrchestrator] Phase 4: Synthesizing report...');
      const synthesis = this.synthesizeResults(
        runId,
        allFiles.length,
        archReport,
        depReport,
        qualityReport,
        docsReport,
      );

      // Update run status
      await this.db.updateAuditRun(runId, {
        completedAt: Date.now(),
        status: 'completed',
        totalFiles: allFiles.length,
        findingCount: synthesis.totalFindings,
      });

      console.debug(`[AuditOrchestrator] Audit complete: ${synthesis.totalFindings} findings`);
      return synthesis;
    } catch (error) {
      console.error('[AuditOrchestrator] Audit failed:', error);
      await this.db.updateAuditRun(runId, {
        completedAt: Date.now(),
        status: 'failed',
      });
      throw error;
    }
  }

  /**
   * Run Architecture Agent
   */
  private async runArchitectureAgent(
    files: { path: string; content: string; imports: string[] }[],
  ): Promise<ArchitectureReport> {
    const agent = new ArchitectureAgent();
    return agent.analyze(files);
  }

  /**
   * Run Dependency Agent
   */
  private async runDependencyAgent(
    files: { path: string; content: string; imports: string[] }[],
  ): Promise<DependencyReport> {
    const agent = new DependencyAgent();
    // Filter to package.json files for dependency analysis
    const packageFiles = files
      .filter((f) => f.path.endsWith('package.json'))
      .map((f) => ({ path: f.path, content: f.content }));
    return agent.analyze(packageFiles);
  }

  /**
   * Run Quality Agent
   */
  private async runQualityAgent(
    files: { path: string; content: string; imports: string[] }[],
  ): Promise<QualityReport> {
    const agent = new QualityAgent();
    return agent.analyze(files.map((f) => ({ path: f.path, content: f.content })));
  }

  /**
   * Run Documentation Agent
   */
  private async runDocsAgent(
    files: { path: string; content: string; imports: string[] }[],
  ): Promise<DocsReport> {
    const agent = new DocsAgent();
    return agent.analyze(files.map((f) => ({ path: f.path, content: f.content })));
  }

  /**
   * Persist all results to the database
   */
  private async persistResults(
    runId: string,
    archReport: ArchitectureReport,
    depReport: DependencyReport,
    qualityReport: QualityReport,
    docsReport: DocsReport,
  ): Promise<void> {
    // Phase 11.5: prefix finding IDs with runId so later runs cannot overwrite earlier findings.
    // Previous issue: arch-1, qual-1, etc. restarted from 1 on every run.
    // Save architecture findings
    for (const finding of archReport.findings) {
      await this.db.saveFinding({
        id: `${runId}::${finding.id}`,
        runId,
        agentId: 'architecture',
        file: finding.file,
        type: finding.type,
        severity: finding.severity,
        description: finding.description,
        recommendation: finding.recommendation,
        lineNumber: finding.line,
      });
    }

    // Save dependency findings
    for (const finding of depReport.findings) {
      await this.db.saveFinding({
        id: `${runId}::${finding.id}`,
        runId,
        agentId: 'dependencies',
        file: finding.package,
        type: finding.type,
        severity: finding.severity,
        description: finding.description,
        recommendation: finding.recommendation,
        cveId: finding.cveId,
      });
    }

    // Save quality findings
    for (const finding of qualityReport.findings) {
      await this.db.saveFinding({
        id: `${runId}::${finding.id}`,
        runId,
        agentId: 'quality',
        file: finding.file,
        type: finding.type,
        severity: finding.severity,
        description: finding.description,
        recommendation: finding.recommendation,
        lineNumber: finding.line,
      });
    }

    // Save docs findings
    for (const finding of docsReport.findings) {
      await this.db.saveFinding({
        id: `${runId}::${finding.id}`,
        runId,
        agentId: 'docs',
        file: finding.file,
        type: finding.type,
        severity: finding.severity,
        description: finding.description,
        recommendation: finding.recommendation,
      });
    }
  }

  /**
   * Synthesize results from all agents into a unified report
   */
  private synthesizeResults(
    runId: string,
    totalFiles: number,
    archReport: ArchitectureReport,
    depReport: DependencyReport,
    qualityReport: QualityReport,
    docsReport: DocsReport,
  ): AuditSynthesisResult {
    const allFindings = [
      ...archReport.findings,
      ...depReport.findings.map((f) => ({
        ...f,
        id: f.id,
        file: f.package, // Normalize for hotspot detection
      })),
      ...qualityReport.findings,
      ...docsReport.findings,
    ];

    const criticalCount = allFindings.filter((f) => f.severity === 'critical').length;
    const warningCount = allFindings.filter((f) => f.severity === 'warning').length;
    const infoCount = allFindings.filter((f) => f.severity === 'info').length;

    // Detect hotspots: files with many findings
    const fileFindingCount = new Map<string, { count: number; categories: Set<string>; maxSeverity: 'critical' | 'warning' | 'info' }>();
    for (const finding of allFindings) {
      const existing = fileFindingCount.get(finding.file) || {
        count: 0,
        categories: new Set<string>(),
        maxSeverity: 'info' as const,
      };
      existing.count++;
      existing.categories.add(finding.type);
      if (finding.severity === 'critical') existing.maxSeverity = 'critical';
      else if (finding.severity === 'warning' && existing.maxSeverity === 'info')
        existing.maxSeverity = 'warning';
      fileFindingCount.set(finding.file, existing);
    }

    const hotspots: HotspotLocation[] = Array.from(fileFindingCount.entries())
      .filter(([, v]) => v.count >= 3 && v.maxSeverity !== 'info')
      .sort(([, a], [, b]) => b.count - a.count)
      .slice(0, 20)
      .map(([file, v]) => ({
        file,
        severity: v.maxSeverity as 'critical' | 'warning',
        findingCount: v.count,
        categories: Array.from(v.categories),
      }));

    // Generate recommendations
    const recommendations: string[] = [];

    if (archReport.metrics.circularDependencyCount > 0) {
      recommendations.push(
        `Resolve ${archReport.metrics.circularDependencyCount} circular dependencies to improve code maintainability.`,
      );
    }

    if (qualityReport.metrics.filesAboveComplexityThreshold > 0) {
      recommendations.push(
        `Refactor ${qualityReport.metrics.filesAboveComplexityThreshold} files with high cyclomatic complexity.`,
      );
    }

    if (depReport.metrics.vulnerableCount > 0) {
      recommendations.push(
        `Update ${depReport.metrics.vulnerableCount} vulnerable dependencies immediately.`,
      );
    }

    if (docsReport.metrics.filesWithoutDocs.length > 5) {
      recommendations.push(
        `Add documentation to ${docsReport.metrics.filesWithoutDocs.length} files lacking documentation.`,
      );
    }

    if (archReport.metrics.largestFiles.length > 0) {
      const largest = archReport.metrics.largestFiles[0];
      recommendations.push(
        `Consider splitting ${largest.path} (${largest.size} lines) - it's the largest file in the codebase.`,
      );
    }

    // Generate summary
    const summary = [
      `Audit complete: ${totalFiles} files analyzed.`,
      `Found ${allFindings.length} total findings: ${criticalCount} critical, ${warningCount} warnings, ${infoCount} informational.`,
      `${hotspots.length} hotspot files identified requiring attention.`,
    ].join('\n');

    return {
      id: runId,
      timestamp: Date.now(),
      totalFiles,
      totalFindings: allFindings.length,
      criticalCount,
      warningCount,
      infoCount,
      reports: {
        architecture: archReport,
        dependencies: depReport,
        quality: qualityReport,
        docs: docsReport,
      },
      summary,
      hotspots,
      recommendations,
    };
  }
}
