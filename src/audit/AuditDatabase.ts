// Intentionally retained: Dormant audit framework components.
/**
 * AuditDatabase.ts
 * 
 * TASK-1004: Persist intermediate results to a local SQLite database
 * for incremental audits.
 * 
 * This module provides the database layer for storing audit results,
 * file hashes, and incremental scan state.
 */

export interface AuditRun {
  id: string;
  startedAt: number;
  completedAt?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  config: string; // JSON string of AuditConfig
  totalFiles: number;
  maxDepth: number;
  findingCount: number;
}

export interface AuditFileResult {
  runId: string;
  filePath: string;
  fileHash: string;
  depth: number;
  architectureFindings: number;
  dependencyFindings: number;
  qualityFindings: number;
  docsFindings: number;
}

export interface AuditFinding {
  id: string;
  runId: string;
  agentId: string;
  file: string;
  type: string;
  severity: string;
  description: string;
  recommendation?: string;
  lineNumber?: number;
  cveId?: string;
  metadata?: string; // JSON string for extra data
}

export interface FileHashRecord {
  filePath: string;
  hash: string;
  lastScannedAt: number;
  lastModifiedAt: number;
}

/**
 * SQLite-backed audit database
 * In production, this wraps the actual SQLite connection provided by Tauri
 */
export class AuditDatabase {
  private db: IDBDatabase | null = null;
  private readonly DB_NAME = 'moreai_audit';
  private readonly VERSION = 1;

  /**
   * Initialize the database
   * Uses IndexedDB in browser context; would use SQLite via Tauri in production
   */
  async initialize(): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.DB_NAME, this.VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        // Audit runs table
        if (!db.objectStoreNames.contains('audit_runs')) {
          const runsStore = db.createObjectStore('audit_runs', { keyPath: 'id' });
          runsStore.createIndex('status', 'status', { unique: false });
          runsStore.createIndex('startedAt', 'startedAt', { unique: false });
        }

        // File results table
        if (!db.objectStoreNames.contains('audit_file_results')) {
          const fileStore = db.createObjectStore('audit_file_results', {
            keyPath: ['runId', 'filePath'],
          });
          fileStore.createIndex('runId', 'runId', { unique: false });
          fileStore.createIndex('filePath', 'filePath', { unique: false });
        }

        // Findings table
        if (!db.objectStoreNames.contains('audit_findings')) {
          const findingsStore = db.createObjectStore('audit_findings', {
            keyPath: 'id',
          });
          findingsStore.createIndex('runId', 'runId', { unique: false });
          findingsStore.createIndex('agentId', 'agentId', { unique: false });
          findingsStore.createIndex('severity', 'severity', { unique: false });
        }

        // File hash cache
        if (!db.objectStoreNames.contains('file_hashes')) {
          const hashStore = db.createObjectStore('file_hashes', { keyPath: 'filePath' });
          hashStore.createIndex('lastScannedAt', 'lastScannedAt', { unique: false });
        }
      };

      request.onsuccess = (event) => {
        this.db = (event.target as IDBOpenDBRequest).result;
        console.debug('[AuditDatabase] Initialized successfully');
        resolve();
      };

      request.onerror = (event) => {
        console.error('[AuditDatabase] Failed to initialize', event);
        reject(new Error('Failed to open audit database'));
      };
    });
  }

  /**
   * Start a new audit run
   */
  async createAuditRun(run: Omit<AuditRun, 'status'>): Promise<void> {
    await this.ensureDb();
    return this.put('audit_runs', { ...run, status: 'running' });
  }

  /**
   * Update an audit run
   */
  async updateAuditRun(id: string, updates: Partial<AuditRun>): Promise<void> {
    await this.ensureDb();
    const existing = await this.get<AuditRun>('audit_runs', id);
    if (existing) {
      await this.put('audit_runs', { ...existing, ...updates });
    }
  }

  /**
   * Save file-level audit results
   */
  async saveFileResult(result: AuditFileResult): Promise<void> {
    await this.ensureDb();
    await this.put('audit_file_results', result);
  }

  /**
   * Save audit findings
   */
  async saveFinding(finding: AuditFinding): Promise<void> {
    await this.ensureDb();
    await this.put('audit_findings', finding);
  }

  /**
   * Batch save findings
   */
  async saveFindings(findings: AuditFinding[]): Promise<void> {
    for (const finding of findings) {
      await this.saveFinding(finding);
    }
  }

  /**
   * Save/update file hash
   */
  async saveFileHash(hash: FileHashRecord): Promise<void> {
    await this.ensureDb();
    await this.put('file_hashes', hash);
  }

  /**
   * Get all file hashes for incremental scanning
   */
  async getAllFileHashes(): Promise<FileHashRecord[]> {
    await this.ensureDb();
    return this.getAll('file_hashes');
  }

  /**
   * Get all findings for a specific run
   */
  async getFindingsByRun(runId: string): Promise<AuditFinding[]> {
    await this.ensureDb();
    return this.getByIndex<AuditFinding>('audit_findings', 'runId', runId);
  }

  /**
   * Get all findings by severity
   */
  async getFindingsBySeverity(
    severity: string,
  ): Promise<AuditFinding[]> {
    await this.ensureDb();
    return this.getByIndex<AuditFinding>('audit_findings', 'severity', severity);
  }

  /**
   * Get the latest completed audit run
   */
  async getLatestRun(): Promise<AuditRun | null> {
    await this.ensureDb();
    const runs = await this.getByIndex<AuditRun>('audit_runs', 'status', 'completed');
    if (runs.length === 0) return null;
    runs.sort((a, b) => b.startedAt - a.startedAt);
    return runs[0];
  }

  /**
   * Get a specific audit run
   */
  async getRun(runId: string): Promise<AuditRun | null> {
    await this.ensureDb();
    return this.get<AuditRun>('audit_runs', runId);
  }

  /**
   * Get summary statistics for the dashboard
   */
  async getSummary(): Promise<{
    totalRuns: number;
    totalFindings: number;
    criticalFindings: number;
    warningFindings: number;
    lastRunAt: number | null;
  }> {
    await this.ensureDb();

    const runs = await this.getAll<AuditRun>('audit_runs');
    const findings = await this.getAll<AuditFinding>('audit_findings');

    return {
      totalRuns: runs.length,
      totalFindings: findings.length,
      criticalFindings: findings.filter((f) => f.severity === 'critical').length,
      warningFindings: findings.filter((f) => f.severity === 'warning').length,
      lastRunAt: runs.length > 0
        ? Math.max(...runs.map((r) => r.startedAt))
        : null,
    };
  }

  /**
   * Delete old audit data to save space
   */
  async cleanupOlderThan(maxAgeMs: number): Promise<number> {
    await this.ensureDb();
    const cutoff = Date.now() - maxAgeMs;
    const runs = await this.getAll<AuditRun>('audit_runs');
    let cleaned = 0;

    for (const run of runs) {
      if (run.startedAt < cutoff) {
        // Delete findings for this run
        const runFindings = await this.getFindingsByRun(run.id);
        for (const finding of runFindings) {
          await this.delete('audit_findings', finding.id);
          cleaned++;
        }
        // Delete file results for this run
        const fileResults = await this.getByIndex<AuditFileResult>(
          'audit_file_results',
          'runId',
          run.id,
        );
        for (const fr of fileResults) {
          await this.delete('audit_file_results', [fr.runId, fr.filePath]);
        }
        // Delete the run itself
        await this.delete('audit_runs', run.id);
        cleaned++;
      }
    }

    console.debug(`[AuditDatabase] Cleaned ${cleaned} old records`);
    return cleaned;
  }

  // === IndexedDB Helpers ===

  private async ensureDb(): Promise<void> {
    if (!this.db) {
      await this.initialize();
    }
  }

  private async put<T>(storeName: string, value: T): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const request = store.put(value);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  private async get<T>(storeName: string, key: any): Promise<T | null> {
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const request = store.get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  private async getAll<T>(storeName: string): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  private async getByIndex<T>(
    storeName: string,
    indexName: string,
    value: any,
  ): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const index = store.index(indexName);
      const request = index.getAll(value);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  private async delete(storeName: string, key: any): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const request = store.delete(key);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
}

// Singleton instance
let dbInstance: AuditDatabase | null = null;

export function getAuditDatabase(): AuditDatabase {
  if (!dbInstance) {
    dbInstance = new AuditDatabase();
  }
  return dbInstance;
}
