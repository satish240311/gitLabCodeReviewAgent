import crypto from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AgentReviewResult,
  GitLabFileDiff,
  MergeRequestContext,
  ReviewCategory,
  ReviewDepth,
  ReviewFinding,
  ReviewFocus,
  ReviewSeverity,
  ReviewVerdict,
} from '../src/types/review.ts';

const MODEL_ID = 'gemini-4-hydrogen';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function annotateUnifiedDiff(diffText: string): string {
  const lines = diffText.split('\n');
  const out: string[] = [];
  let newLine = 0;
  let oldLine = 0;

  for (const line of lines) {
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      out.push(line);
      continue;
    }

    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
      out.push(line);
      continue;
    }

    if (line.startsWith('+')) {
      out.push(`[L${newLine}] ${line}`);
      newLine += 1;
    } else if (line.startsWith('-')) {
      out.push(`[DEL:${oldLine}] ${line}`);
      oldLine += 1;
    } else if (line.startsWith('\\')) {
      out.push(line);
    } else {
      out.push(`[L${newLine}] ${line}`);
      oldLine += 1;
      newLine += 1;
    }
  }

  return out.join('\n');
}

function buildFilesPromptBlock(files: GitLabFileDiff[]): string {
  const maxTotalChars = 90000;
  let accumulated = 0;
  const blocks: string[] = [];

  for (const file of files) {
    const status = file.new_file
      ? 'ADDED'
      : file.deleted_file
        ? 'DELETED'
        : file.renamed_file
          ? 'RENAMED'
          : 'MODIFIED';
    const annotated = annotateUnifiedDiff(file.diff || '');
    const chunk = [
      `### File: ${file.new_path} (${status})`,
      '```diff',
      annotated,
      '```',
    ].join('\n');

    if (accumulated + chunk.length > maxTotalChars) {
      blocks.push(
        `### File: ${file.new_path} (${status})\n(Diff truncated due to prompt size budget; summarize remaining files if needed.)`
      );
      break;
    }
    blocks.push(chunk);
    accumulated += chunk.length;
  }

  return blocks.join('\n\n');
}

export function parseRawUnifiedDiff(rawDiff: string): GitLabFileDiff[] {
  const normalized = rawDiff.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const fileSections = normalized.split(/(?=^diff --git )/m).filter((s) => s.trim().length > 0);
  if (fileSections.length === 1 && !fileSections[0].startsWith('diff --git ')) {
    const plusMatch = normalized.match(/^\+\+\+\s+(?:b\/)?([^\s\n]+)/m);
    const minusMatch = normalized.match(/^---\s+(?:a\/)?([^\s\n]+)/m);
    const filePath = plusMatch?.[1] && plusMatch[1] !== '/dev/null'
      ? plusMatch[1]
      : minusMatch?.[1] || 'patch.diff';
    const hunkIndex = normalized.indexOf('@@');
    const diffBody = hunkIndex >= 0 ? normalized.slice(hunkIndex) : normalized;
    return [
      {
        old_path: filePath,
        new_path: filePath,
        new_file: minusMatch?.[1] === '/dev/null',
        renamed_file: false,
        deleted_file: plusMatch?.[1] === '/dev/null',
        diff: diffBody,
      },
    ];
  }

  return fileSections.map((section) => {
    const headerMatch = section.match(/^diff --git a\/(.+?) b\/(.+?)$/m);
    const plusMatch = section.match(/^\+\+\+\s+(?:b\/)?([^\s\n]+)/m);
    const minusMatch = section.match(/^---\s+(?:a\/)?([^\s\n]+)/m);

    const oldPath =
      headerMatch?.[1] ||
      (minusMatch?.[1] && minusMatch[1] !== '/dev/null' ? minusMatch[1] : 'unknown');
    const newPath =
      headerMatch?.[2] ||
      (plusMatch?.[1] && plusMatch[1] !== '/dev/null' ? plusMatch[1] : oldPath);

    const hunkIndex = section.indexOf('@@');
    const diffBody = hunkIndex >= 0 ? section.slice(hunkIndex) : section;

    return {
      old_path: oldPath,
      new_path: newPath,
      new_file: minusMatch?.[1] === '/dev/null' || /^new file mode /m.test(section),
      renamed_file: oldPath !== newPath && !/^new file mode /m.test(section),
      deleted_file: plusMatch?.[1] === '/dev/null' || /^deleted file mode /m.test(section),
      diff: diffBody,
    };
  });
}

const FOCUS_INSTRUCTIONS: Record<ReviewFocus, string> = {
  all: 'Evaluate security vulnerabilities, logic bugs, race conditions, performance bottlenecks, error handling, and maintainability across all changed lines.',
  security:
    'Prioritize application security: authentication/authorization flaws, injection vectors (SQL, command, XSS, SSRF), secret exposure, insecure cryptography, and unsafe deserialization.',
  bugs: 'Prioritize correctness and edge cases: null/undefined dereferences, off-by-one errors, unhandled promise rejections, state corruption, and concurrency/race bugs.',
  performance:
    'Prioritize runtime and memory efficiency: N+1 queries, blocking I/O in async paths, unnecessary re-renders, unbounded allocations, and algorithmic complexity.',
  architecture:
    'Prioritize API design, modularity, separation of concerns, type safety, backwards compatibility, and testability.',
};

interface RawGeminiReview {
  verdict: ReviewVerdict;
  riskLevel: 'low' | 'medium' | 'high';
  summary: string;
  keyStrengths: string[];
  findings: Array<{
    severity: ReviewSeverity;
    category: ReviewCategory;
    file: string;
    line: number;
    endLine?: number;
    title: string;
    explanation: string;
    suggestion: string;
    patch?: string;
  }>;
}

export async function runAgentCodeReview(params: {
  mr: MergeRequestContext;
  focus: ReviewFocus;
  depth: ReviewDepth;
  customRules?: string;
}): Promise<AgentReviewResult> {
  const { mr, focus, depth, customRules } = params;

  if (!mr.files || mr.files.length === 0) {
    throw new Error('No file diffs found in this Merge Request to review.');
  }

  const ai = getGeminiClient();
  const filesBlock = buildFilesPromptBlock(mr.files);

  const systemInstruction = [
    'You are a principal software engineer performing an automated GitLab Merge Request code review.',
    'Review ONLY the provided diff hunks and context. Never invent files or line numbers that do not appear in the diff.',
    'Each line in the diff is prefixed with [L<number>] for the new-file line number or [DEL:<number>] for deleted lines.',
    'When reporting a finding, set `file` to the exact `new_path` and set `line` to the exact integer from `[L<number>]` where the issue occurs.',
    'Keep findings actionable, concrete, and concise. Only provide `patch` when a clean drop-in replacement snippet for the flagged line(s) adds clear value (without diff +/- prefixes or markdown fences).',
    'Focus directive: ' + FOCUS_INSTRUCTIONS[focus],
    customRules?.trim()
      ? `Repository-specific team guidelines:\n${customRules.trim()}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const userPrompt = [
    `Merge Request Title: ${mr.title}`,
    `Branches: ${mr.sourceBranch} -> ${mr.targetBranch}`,
    `Author: ${mr.authorName}`,
    mr.description ? `Description:\n${mr.description}` : 'Description: (none provided)',
    '',
    `Changed Files (${mr.files.length}):`,
    filesBlock,
  ].join('\n');

  const response = await ai.models.generateContent({
    model: MODEL_ID,
    contents: userPrompt,
    config: {
      systemInstruction,
      thinkingConfig: {
        thinkingLevel: depth === 'deep' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM,
      },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          verdict: {
            type: Type.STRING,
            enum: ['approve', 'request_changes', 'comment'],
            description:
              'Merge recommendation: request_changes if critical/major issues exist, comment if minor/nit feedback only, approve if clean.',
          },
          riskLevel: {
            type: Type.STRING,
            enum: ['low', 'medium', 'high'],
            description: 'Overall change risk assessment.',
          },
          summary: {
            type: Type.STRING,
            description: 'Concise 2-4 sentence technical overview of the MR and key review conclusions.',
          },
          keyStrengths: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Up to 3 concrete positive engineering practices observed in the diff.',
          },
          findings: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                severity: {
                  type: Type.STRING,
                  enum: ['critical', 'major', 'minor', 'nit'],
                },
                category: {
                  type: Type.STRING,
                  enum: ['security', 'bug', 'performance', 'maintainability', 'testing'],
                },
                file: {
                  type: Type.STRING,
                  description: 'Exact file path from the diff.',
                },
                line: {
                  type: Type.INTEGER,
                  description: 'Exact [L<number>] integer line number in the new file.',
                },
                endLine: {
                  type: Type.INTEGER,
                  description: 'Optional ending line number if the issue spans multiple lines.',
                },
                title: {
                  type: Type.STRING,
                  description: 'Short, specific finding headline.',
                },
                explanation: {
                  type: Type.STRING,
                  description: 'Clear explanation of why this is an issue and its impact.',
                },
                suggestion: {
                  type: Type.STRING,
                  description: 'Concrete remediation steps.',
                },
                patch: {
                  type: Type.STRING,
                  description: 'Optional replacement code snippet for the flagged line(s), raw code only.',
                },
              },
              required: [
                'severity',
                'category',
                'file',
                'line',
                'title',
                'explanation',
                'suggestion',
              ],
            },
          },
        },
        required: ['verdict', 'riskLevel', 'summary', 'keyStrengths', 'findings'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) {
    throw new Error('Gemini returned an empty review response.');
  }

  let parsed: RawGeminiReview;
  try {
    parsed = JSON.parse(rawText) as RawGeminiReview;
  } catch {
    throw new Error('Failed to parse structured JSON from Gemini review output.');
  }

  const findings: ReviewFinding[] = (parsed.findings || []).map((f, index) => ({
    id: `finding-${index + 1}-${crypto.randomBytes(3).toString('hex')}`,
    severity: f.severity,
    category: f.category,
    file: f.file,
    line: Math.max(1, Number(f.line) || 1),
    endLine: f.endLine ? Math.max(1, Number(f.endLine)) : undefined,
    title: f.title,
    explanation: f.explanation,
    suggestion: f.suggestion,
    patch: f.patch,
  }));

  const critical = findings.filter((f) => f.severity === 'critical').length;
  const major = findings.filter((f) => f.severity === 'major').length;
  const minor = findings.filter((f) => f.severity === 'minor').length;
  const nit = findings.filter((f) => f.severity === 'nit').length;

  return {
    reviewId: `rev_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: new Date().toISOString(),
    mrTitle: mr.title,
    sourceBranch: mr.sourceBranch,
    targetBranch: mr.targetBranch,
    model: MODEL_ID,
    verdict: parsed.verdict,
    summary: parsed.summary,
    riskLevel: parsed.riskLevel,
    keyStrengths: (parsed.keyStrengths || []).slice(0, 4),
    findings,
    stats: {
      filesReviewed: mr.files.length,
      totalFindings: findings.length,
      critical,
      major,
      minor,
      nit,
    },
  };
}
