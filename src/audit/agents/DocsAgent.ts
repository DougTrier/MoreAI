// Intentionally retained: Dormant audit framework components.
/**
 * DocsAgent.ts
 * 
 * TASK-1002: Deterministic documentation analysis agent
 * Analyzes documentation coverage, quality, and consistency
 */

export interface DocsFinding {
  id: string;
  type: 'missing' | 'incomplete' | 'outdated' | 'style' | 'coverage';
  severity: 'info' | 'warning' | 'critical';
  file: string;
  description: string;
  recommendation?: string;
}

export interface DocsReport {
  agentId: string;
  timestamp: number;
  filesAnalyzed: number;
  findings: DocsFinding[];
  metrics: {
    documentedExports: number;
    totalExports: number;
    documentationCoverage: number;
    filesWithReadme: number;
    totalDirectories: number;
    averageCommentDensity: number;
    filesWithoutDocs: string[];
  };
}

/**
 * Deterministic Documentation Agent
 */
export class DocsAgent {
  private findings: DocsFinding[] = [];
  private findingCounter = 0;

  analyze(files: { path: string; content: string }[]): DocsReport {
    this.reset();

    let totalExports = 0;
    let documentedExports = 0;
    let totalCommentLines = 0;
    let totalLines = 0;
    const filesWithoutDocs: string[] = [];

    for (const file of files) {
      const result = this.analyzeFile(file);
      totalExports += result.exports;
      documentedExports += result.documented;
      totalCommentLines += result.commentLines;
      totalLines += result.totalLines;

      if (result.hasNoDocs && !this.isTestFile(file.path)) {
        filesWithoutDocs.push(file.path);
      }
    }

    return {
      agentId: 'docs-agent-v1',
      timestamp: Date.now(),
      filesAnalyzed: files.length,
      findings: this.findings,
      metrics: {
        documentedExports,
        totalExports,
        documentationCoverage:
          totalExports > 0
            ? Math.round((documentedExports / totalExports) * 100)
            : 0,
        filesWithReadme: 0, // Would need directory scanning
        totalDirectories: 0,
        averageCommentDensity:
          totalLines > 0
            ? Math.round((totalCommentLines / totalLines) * 100) / 100
            : 0,
        filesWithoutDocs,
      },
    };
  }

  private reset(): void {
    this.findings = [];
    this.findingCounter = 0;
  }

  /**
   * Analyze a single file for documentation
   */
  private analyzeFile(file: { path: string; content: string }): {
    exports: number;
    documented: number;
    commentLines: number;
    totalLines: number;
    hasNoDocs: boolean;
  } {
    const lines = file.content.split('\n');
    const totalLines = lines.length;

    // Count comment lines
    let commentLines = 0;
    let inBlockComment = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (inBlockComment) {
        commentLines++;
        if (trimmed.includes('*/')) inBlockComment = false;
      } else if (trimmed.startsWith('/**') || trimmed.startsWith('/*')) {
        commentLines++;
        if (!trimmed.includes('*/')) inBlockComment = true;
      } else if (trimmed.startsWith('//')) {
        commentLines++;
      }
    }

    // Count exports and their documentation
    let exports = 0;
    let documented = 0;
    const exportRegex = /export\s+(?:default\s+)?(?:function|class|const|let|var|interface|type|enum)\s+(\w+)/g;
    let match;

    while ((match = exportRegex.exec(file.content)) !== null) {
      exports++;
      // Check if there's a JSDoc comment before this export
      const beforeExport = file.content.substring(0, match.index);
      if (beforeExport.trimEnd().endsWith('*/')) {
        // Check if the comment block is a JSDoc
        const lastCommentStart = beforeExport.lastIndexOf('/**');
        if (lastCommentStart > beforeExport.lastIndexOf('*/', lastCommentStart + 1)) {
          documented++;
        }
      }
    }

    // Check for file-level documentation
    const hasFileDoc = lines.some(
      (line) => line.trim().startsWith('/**') || line.trim().startsWith('/*!'),
    );

    // Check for files with no documentation at all
    const hasNoDocs = !hasFileDoc && commentLines < 2 && exports > 0;

    if (hasNoDocs && exports > 3 && !this.isTestFile(file.path)) {
      this.addFinding({
        type: 'missing',
        severity: 'warning',
        file: file.path,
        description: `File with ${exports} exports has no documentation.`,
        recommendation: 'Add JSDoc comments to exported functions, classes, and interfaces.',
      });
    }

    // Check for low documentation density in large files
    if (totalLines > 100 && commentLines / totalLines < 0.05) {
      this.addFinding({
        type: 'coverage',
        severity: 'info',
        file: file.path,
        description: `Low documentation density: ${Math.round((commentLines / totalLines) * 100)}% comments in ${totalLines} lines.`,
        recommendation: 'Add more inline documentation for complex logic.',
      });
    }

    // Check for deprecated JSDoc tags without @deprecated
    const deprecatedPatterns = [/@deprecated/g, /DEPRECATED/gi, /deprecated/gi];
    for (const pattern of deprecatedPatterns) {
      const matches = file.content.match(pattern);
      if (matches && !file.content.includes('@deprecated')) {
        this.addFinding({
          type: 'style',
          severity: 'info',
          file: file.path,
          description: 'Code mentions "deprecated" but lacks @deprecated JSDoc tag.',
          recommendation: 'Add @deprecated tag with migration guidance.',
        });
        break;
      }
    }

    return { exports, documented, commentLines, totalLines, hasNoDocs };
  }

  private isTestFile(path: string): boolean {
    return (
      path.includes('.test.') ||
      path.includes('.spec.') ||
      path.includes('__tests__') ||
      path.includes('/tests/')
    );
  }

  private addFinding(finding: Omit<DocsFinding, 'id'>): void {
    this.findings.push({
      ...finding,
      id: `docs-${++this.findingCounter}`,
    });
  }
}
