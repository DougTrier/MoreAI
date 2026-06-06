// Intentionally retained: Dormant audit framework components.
/**
 * QualityAgent.ts
 * 
 * TASK-1002: Deterministic code quality analysis agent
 * Analyzes code quality metrics: complexity, duplication, lint rules, etc.
 */

export interface QualityFinding {
  id: string;
  type: 'complexity' | 'duplication' | 'style' | 'best_practice' | 'security';
  severity: 'info' | 'warning' | 'critical';
  file: string;
  line?: number;
  description: string;
  recommendation?: string;
}

export interface QualityReport {
  agentId: string;
  timestamp: number;
  filesAnalyzed: number;
  findings: QualityFinding[];
  metrics: {
    averageComplexity: number;
    maxComplexity: number;
    totalLinesOfCode: number;
    commentRatio: number;
    duplicationRatio: number;
    filesAboveComplexityThreshold: number;
  };
  complexityByFile: { path: string; complexity: number; lines: number }[];
}

/**
 * Deterministic Quality Agent
 */
export class QualityAgent {
  private findings: QualityFinding[] = [];
  private findingCounter = 0;
  private complexityByFile: { path: string; complexity: number; lines: number }[] = [];

  private readonly COMPLEXITY_THRESHOLD = 15;
  private readonly MAX_LINE_LENGTH = 120;

  analyze(files: { path: string; content: string }[]): QualityReport {
    this.reset();

    for (const file of files) {
      this.analyzeFile(file);
    }

    // Detect code duplication across files
    this.detectDuplication(files);

    return {
      agentId: 'quality-agent-v1',
      timestamp: Date.now(),
      filesAnalyzed: files.length,
      findings: this.findings,
      metrics: this.computeMetrics(files),
      complexityByFile: this.complexityByFile,
    };
  }

  private reset(): void {
    this.findings = [];
    this.complexityByFile = [];
    this.findingCounter = 0;
  }

  /**
   * Analyze a single file for quality issues
   */
  private analyzeFile(file: { path: string; content: string }): void {
    const lines = file.content.split('\n');
    const complexity = this.calculateCyclomaticComplexity(file.content);

    this.complexityByFile.push({
      path: file.path,
      complexity,
      lines: lines.length,
    });

    // High complexity
    if (complexity > this.COMPLEXITY_THRESHOLD * 2) {
      this.addFinding({
        type: 'complexity',
        severity: 'critical',
        file: file.path,
        description: `Very high cyclomatic complexity: ${complexity}. Code is hard to test and maintain.`,
        recommendation: 'Refactor into smaller, focused functions. Extract conditional logic into separate functions.',
      });
    } else if (complexity > this.COMPLEXITY_THRESHOLD) {
      this.addFinding({
        type: 'complexity',
        severity: 'warning',
        file: file.path,
        description: `High cyclomatic complexity: ${complexity}. Consider simplifying.`,
        recommendation: 'Break down complex functions into smaller units.',
      });
    }

    // Long lines
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > this.MAX_LINE_LENGTH) {
        this.addFinding({
          type: 'style',
          severity: 'info',
          file: file.path,
          line: i + 1,
          description: `Line ${i + 1} exceeds ${this.MAX_LINE_LENGTH} characters (${lines[i].length}).`,
          recommendation: 'Break the line to improve readability.',
        });
      }
    }

    // Check for console.log in production code
    const consoleLogRegex = /console\.(log|warn|error|debug)\(/g;
    const consoleMatches = file.content.match(consoleLogRegex);
    if (consoleMatches && consoleMatches.length > 3) {
      this.addFinding({
        type: 'best_practice',
        severity: 'warning',
        file: file.path,
        description: `${consoleMatches.length} console statements found. Consider using a proper logging framework.`,
        recommendation: 'Replace console statements with a structured logging library.',
      });
    }

    // Check for TODO/FIXME comments
    const todoRegex = /\/\/\s*TODO[:\s]/gi;
    const fixmeRegex = /\/\/\s*FIXME[:\s]/gi;
    const todoCount = (file.content.match(todoRegex) || []).length;
    const fixmeCount = (file.content.match(fixmeRegex) || []).length;

    if (todoCount > 5) {
      this.addFinding({
        type: 'best_practice',
        severity: 'info',
        file: file.path,
        description: `${todoCount} TODO comments found. Track these as technical debt.`,
        recommendation: 'Create tickets for each TODO and schedule them for resolution.',
      });
    }
    if (fixmeCount > 0) {
      this.addFinding({
        type: 'best_practice',
        severity: 'warning',
        file: file.path,
        description: `${fixmeCount} FIXME comments found. These indicate known issues.`,
        recommendation: 'Address FIXME items before they become critical problems.',
      });
    }

    // Check for deep nesting
    const maxNesting = this.calculateMaxNesting(file.content);
    if (maxNesting > 4) {
      this.addFinding({
        type: 'complexity',
        severity: 'warning',
        file: file.path,
        description: `Deep nesting detected (level ${maxNesting}). Hard to follow logic.`,
        recommendation: 'Use early returns or extract nested blocks into separate functions.',
      });
    }

    // Check for security: eval() usage
    if (file.content.includes('eval(')) {
      this.addFinding({
        type: 'security',
        severity: 'critical',
        file: file.path,
        description: 'eval() usage detected. This is a major security risk.',
        recommendation: 'Remove eval() and use alternative approaches.',
      });
    }

    // Check for innerHTML assignment (potential XSS)
    if (file.content.match(/\.innerHTML\s*=/)) {
      this.addFinding({
        type: 'security',
        severity: 'warning',
        file: file.path,
        description: 'innerHTML assignment detected. Potential XSS vulnerability.',
        recommendation: 'Use textContent or sanitize HTML before assignment.',
      });
    }
  }

  /**
   * Calculate cyclomatic complexity (simplified)
   * Counts decision points: if, for, while, case, &&, ||, ? :
   */
  private calculateCyclomaticComplexity(content: string): number {
    let complexity = 1; // Base complexity
    const patterns = [
      /\bif\b/g,
      /\bfor\b/g,
      /\bwhile\b/g,
      /\bcase\b/g,
      /\bcatch\b/g,
      /&&/g,
      /\|\|/g,
      /\?/g, // Ternary
    ];

    for (const pattern of patterns) {
      const matches = content.match(pattern);
      if (matches) {
        complexity += matches.length;
      }
    }

    return complexity;
  }

  /**
   * Calculate maximum nesting depth
   */
  private calculateMaxNesting(content: string): number {
    const lines = content.split('\n');
    let currentDepth = 0;
    let maxDepth = 0;

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith('{')) {
        currentDepth++;
        maxDepth = Math.max(maxDepth, currentDepth);
      } else if (trimmed.startsWith('}')) {
        currentDepth = Math.max(0, currentDepth - 1);
      }
    }

    return maxDepth;
  }

  /**
   * Detect code duplication across files (simplified)
   */
  private detectDuplication(
    files: { path: string; content: string }[],
  ): void {
    const signatures = new Map<string, string[]>();

    for (const file of files) {
      // Extract function signatures as simplified duplication check
      const funcRegex = /(?:function|const|let|var)\s+(\w+)\s*[=(]/g;
      let match;
      while ((match = funcRegex.exec(file.content)) !== null) {
        const sig = match[1];
        if (!signatures.has(sig)) {
          signatures.set(sig, []);
        }
        signatures.get(sig)!.push(file.path);
      }
    }

    // Report functions defined in multiple files as potential duplication
    for (const [sig, locations] of signatures) {
      if (locations.length > 1 && sig.length > 3) {
        this.addFinding({
          type: 'duplication',
          severity: 'info',
          file: locations[0],
          description: `Function "${sig}" is defined in ${locations.length} files. Possible code duplication.`,
          recommendation: 'Extract shared logic into a common utility module.',
        });
      }
    }
  }

  /**
   * Compute aggregate quality metrics
   */
  private computeMetrics(
    files: { path: string; content: string }[],
  ): QualityReport['metrics'] {
    const totalLines = files.reduce(
      (sum, f) => sum + f.content.split('\n').length,
      0,
    );
    const commentLines = files.reduce((sum, f) => {
      const commentCount = (f.content.match(/^\s*\/\//gm) || []).length +
        (f.content.match(/\/\*[\s\S]*?\*\//g) || []).length;
      return sum + commentCount;
    }, 0);

    const complexities = this.complexityByFile.map((c) => c.complexity);
    const avgComplexity =
      complexities.length > 0
        ? Math.round(
            complexities.reduce((a, b) => a + b, 0) / complexities.length,
          )
        : 0;

    return {
      averageComplexity: avgComplexity,
      maxComplexity: Math.max(0, ...complexities),
      totalLinesOfCode: totalLines,
      commentRatio: totalLines > 0 ? Math.round((commentLines / totalLines) * 100) / 100 : 0,
      duplicationRatio: 0, // Would require more sophisticated analysis
      filesAboveComplexityThreshold: complexities.filter(
        (c) => c > this.COMPLEXITY_THRESHOLD,
      ).length,
    };
  }

  private addFinding(finding: Omit<QualityFinding, 'id'>): void {
    this.findings.push({
      ...finding,
      id: `qual-${++this.findingCounter}`,
    });
  }
}
