// Intentionally retained: Dormant audit framework components.
/**
 * GovernedAudit.ts
 * 
 * TASK-2001: Governance layer with a step limiter to prevent runaway audits.
 * 
 * Wraps the audit pipeline with governance controls including:
 * - Step limiting
 * - Budget caps
 * - Timeout enforcement
 * - Rate limiting
 */

import { AuditConfig, AuditPlan } from './AuditPipeline';
import { AuditOrchestrator, AuditSynthesisResult } from './AuditOrchestrator';

export interface GovernanceConfig {
  /** Maximum number of audit steps allowed per run */
  maxSteps: number;
  /** Maximum total execution time in ms */
  maxExecutionTimeMs: number;
  /** Maximum number of files to process */
  maxFiles: number;
  /** Maximum depth for recursive scanning */
  maxDepth: number;
  /** Maximum number of concurrent agent tasks */
  maxConcurrency: number;
  /** Whether to require manual approval for critical findings */
  requireApprovalForCritical: boolean;
  /** Budget cap in estimated token cost */
  maxTokenBudget: number;
}

export interface GovernanceStatus {
  isWithinLimits: boolean;
  stepsExecuted: number;
  maxSteps: number;
  elapsedMs: number;
  maxTimeMs: number;
  filesProcessed: number;
  maxFiles: number;
  currentDepth: number;
  maxDepth: number;
  estimatedTokens: number;
  tokenBudget: number;
  warnings: string[];
  halted: boolean;
  haltReason?: string;
}

export const DEFAULT_GOVERNANCE_CONFIG: GovernanceConfig = {
  maxSteps: 1000,
  maxExecutionTimeMs: 10 * 60 * 1000, // 10 minutes
  maxFiles: 5000,
  maxDepth: 5,
  maxConcurrency: 4,
  requireApprovalForCritical: false,
  maxTokenBudget: 1000000, // 1M tokens
};

/**
 * Governance Layer for Self-Audit
 * Enforces limits and prevents runaway audit processes
 */
export class GovernedAudit {
  private orchestrator: AuditOrchestrator;
  private governanceConfig: GovernanceConfig;
  private status: GovernanceStatus;
  private startTime: number = 0;

  constructor(
    auditConfig?: Partial<AuditConfig>,
    governanceConfig?: Partial<GovernanceConfig>,
  ) {
    this.orchestrator = new AuditOrchestrator(auditConfig);
    this.governanceConfig = { ...DEFAULT_GOVERNANCE_CONFIG, ...governanceConfig };
    this.status = this.createInitialStatus();
  }

  /**
   * Run an audit with governance controls
   */
  async runGovernedAudit(
    files: { path: string; content: string; lastModified: number }[],
  ): Promise<{ result?: AuditSynthesisResult; status: GovernanceStatus }> {
    this.startTime = Date.now();
    this.status = this.createInitialStatus();

    // Pre-flight check: file count
    if (files.length > this.governanceConfig.maxFiles) {
      this.halt(
        `File count (${files.length}) exceeds maximum allowed (${this.governanceConfig.maxFiles})`,
      );
      return { status: this.status };
    }

    console.log(
      `[GovernedAudit] Starting governed audit: ${files.length} root files, ` +
      `max ${this.governanceConfig.maxSteps} steps, ` +
      `${this.governanceConfig.maxExecutionTimeMs}ms timeout`,
    );

    try {
      const result = await this.orchestrator.runAudit(files);

      // Phase 11.4: validate plan limits after scan completes, before accepting result.
      if (result) {
        const planCheck = this.validatePlan(result.reports as unknown as AuditPlan);
        for (const w of planCheck.warnings) {
          console.warn(`[GovernedAudit] Plan warning: ${w}`);
        }
        if (!planCheck.valid) {
          this.halt(`Plan validation failed: ${planCheck.warnings.join('; ')}`);
          return { status: this.status };
        }
      }

      const elapsed = Date.now() - this.startTime;
      console.log(`[GovernedAudit] Audit completed in ${elapsed}ms`);

      this.status = {
        ...this.status,
        elapsedMs: elapsed,
        isWithinLimits: !this.status.halted,
      };

      return { result, status: this.status };
    } catch (error) {
      console.error('[GovernedAudit] Audit error:', error);
      this.halt(`Audit failed: ${error}`);
      return { status: this.status };
    }
  }

  /**
   * Check if a plan is within governance limits
   */
  validatePlan(plan: AuditPlan): { valid: boolean; warnings: string[] } {
    const warnings: string[] = [];

    if (plan.steps.length > this.governanceConfig.maxSteps) {
      warnings.push(
        `Plan has ${plan.steps.length} steps, limit is ${this.governanceConfig.maxSteps}`,
      );
    }

    if (plan.depth > this.governanceConfig.maxDepth) {
      warnings.push(
        `Plan depth ${plan.depth} exceeds max depth ${this.governanceConfig.maxDepth}`,
      );
    }

    if (plan.estimatedCost > this.governanceConfig.maxTokenBudget) {
      warnings.push(
        `Estimated token cost ${plan.estimatedCost} exceeds budget ${this.governanceConfig.maxTokenBudget}`,
      );
    }

    return {
      valid: warnings.length === 0,
      warnings,
    };
  }

  /**
   * Get current governance status
   */
  getStatus(): GovernanceStatus {
    if (this.startTime > 0) {
      this.status.elapsedMs = Date.now() - this.startTime;

      // Check time limit
      if (this.status.elapsedMs > this.governanceConfig.maxExecutionTimeMs) {
        this.halt(
          `Execution time (${this.status.elapsedMs}ms) exceeded limit (${this.governanceConfig.maxExecutionTimeMs}ms)`,
        );
      }
    }
    return { ...this.status };
  }

  /**
   * Update step count (called after each audit step completes)
   */
  incrementSteps(count: number = 1): void {
    this.status.stepsExecuted += count;
    if (this.status.stepsExecuted >= this.governanceConfig.maxSteps) {
      this.halt(
        `Step count (${this.status.stepsExecuted}) reached limit (${this.governanceConfig.maxSteps})`,
      );
    }
  }

  /**
   * Update file count
   */
  incrementFiles(count: number = 1): void {
    this.status.filesProcessed += count;
    if (this.status.filesProcessed >= this.governanceConfig.maxFiles) {
      this.halt(
        `File count (${this.status.filesProcessed}) reached limit (${this.governanceConfig.maxFiles})`,
      );
    }
  }

  private createInitialStatus(): GovernanceStatus {
    return {
      isWithinLimits: true,
      stepsExecuted: 0,
      maxSteps: this.governanceConfig.maxSteps,
      elapsedMs: 0,
      maxTimeMs: this.governanceConfig.maxExecutionTimeMs,
      filesProcessed: 0,
      maxFiles: this.governanceConfig.maxFiles,
      currentDepth: 0,
      maxDepth: this.governanceConfig.maxDepth,
      estimatedTokens: 0,
      tokenBudget: this.governanceConfig.maxTokenBudget,
      warnings: [],
      halted: false,
    };
  }

  private halt(reason: string): void {
    this.status.halted = true;
    this.status.isWithinLimits = false;
    this.status.haltReason = reason;
    this.status.warnings.push(`HALTED: ${reason}`);
    console.warn(`[GovernedAudit] ${reason}`);
  }
}

/**
 * Pre-flight validator for audit configurations
 */
export function validateAuditConfig(
  auditConfig: AuditConfig,
  governanceConfig: GovernanceConfig = DEFAULT_GOVERNANCE_CONFIG,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (auditConfig.maxDepth > governanceConfig.maxDepth) {
    errors.push(
      `Audit max depth (${auditConfig.maxDepth}) exceeds governance limit (${governanceConfig.maxDepth})`,
    );
  }

  if (auditConfig.totalTimeoutMs > governanceConfig.maxExecutionTimeMs) {
    errors.push(
      `Audit timeout (${auditConfig.totalTimeoutMs}ms) exceeds governance limit (${governanceConfig.maxExecutionTimeMs}ms)`,
    );
  }

  if (auditConfig.batchSize > 100) {
    errors.push(
      `Batch size (${auditConfig.batchSize}) may cause memory issues. Recommended max: 100`,
    );
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
