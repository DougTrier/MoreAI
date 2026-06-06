// Intentionally retained: Dormant audit framework components.
/**
 * Self-Audit Module — INTERNAL SCAFFOLD (AUD-HIGH-015)
 * ======================================================
 * Status: internal-only, not wired to any app route.
 *
 * This module is NOT ready for production use. Known gaps:
 *   - File content reads from Tauri fs (partially fixed in Phase 11)
 *   - Import path resolution uses filesystem (fixed in Phase 11)
 *   - Cancellation, timeout, step counters are enforced
 *   - Persistence uses IndexedDB (browser-only, not Tauri SQLite)
 *   - Finding IDs are namespaced per run (fixed in Phase 11)
 *
 * Do NOT advertise as recursive governed audit until all Phase 11 items pass.
 */

export { RecursiveAuditPipeline, IncrementalScanner, AuditPlanner, createDefaultAuditConfig } from './AuditPipeline';
export type { AuditConfig, AuditContext, ScannedFile, FileHashCache, IncrementalScanResult, AuditPlan, AuditPlannerStep } from './AuditPipeline';

export { ArchitectureAgent } from './agents/ArchitectureAgent';
export type { ArchitectureFinding, ArchitectureReport, ComponentNode, DependencyEdge } from './agents/ArchitectureAgent';

export { DependencyAgent } from './agents/DependencyAgent';
export type { DependencyFinding, DependencyReport, DependencyNode } from './agents/DependencyAgent';

export { QualityAgent } from './agents/QualityAgent';
export type { QualityFinding, QualityReport } from './agents/QualityAgent';

export { DocsAgent } from './agents/DocsAgent';
export type { DocsFinding, DocsReport } from './agents/DocsAgent';

export { AuditDatabase, getAuditDatabase } from './AuditDatabase';
export type { AuditRun, AuditFileResult, AuditFinding, FileHashRecord } from './AuditDatabase';

export { AuditOrchestrator } from './AuditOrchestrator';
export type { AuditTask, AuditSynthesisResult, HotspotLocation } from './AuditOrchestrator';
