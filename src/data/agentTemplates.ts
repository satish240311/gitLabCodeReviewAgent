import type { ReviewDepth, ReviewFocus, ReviewSeverity } from '../types/review';

export interface AgentTemplateOptions {
  focus: ReviewFocus;
  depth: ReviewDepth;
  minInlineSeverity: ReviewSeverity;
  postSummaryNote: boolean;
  failPipelineOnCritical: boolean;
}

export function generateReviewAgentTs(opts: AgentTemplateOptions): string {
  const thinkingLevel = opts.depth === 'deep' ? 'ThinkingLevel.HIGH' : 'ThinkingLevel.MEDIUM';
  const severityFilter =
    opts.minInlineSeverity === 'critical'
      ? `['critical']`
      : opts.minInlineSeverity === 'major'
        ? `['critical', 'major']`
        : opts.minInlineSeverity === 'minor'
          ? `['critical', 'major', 'minor']`
          : `['critical', 'major', 'minor', 'nit']`;

  return `/**
 * GitLab Merge Request Code Review Agent
 * Powered by @google/genai (gemini-4-hydrogen) + GitLab REST API v4
 *
 * Required environment variables:
 *   GEMINI_API_KEY       - Gemini API key
 *   GITLAB_TOKEN         - GitLab Personal/Project Access Token (api scope)
 *   CI_API_V4_URL        - GitLab API base (e.g. https://gitlab.com/api/v4)
 *   CI_PROJECT_ID        - Numeric GitLab project ID
 *   CI_MERGE_REQUEST_IID - Merge Request IID
 */
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

interface GitLabDiffFile {
  old_path: string;
  new_path: string;
  new_file: boolean;
  deleted_file: boolean;
  diff: string;
}

interface GitLabMergeRequest {
  iid: number;
  title: string;
  description: string;
  source_branch: string;
  target_branch: string;
  diff_refs: {
    base_sha: string;
    head_sha: string;
    start_sha: string;
  };
}

interface ReviewFinding {
  severity: 'critical' | 'major' | 'minor' | 'nit';
  category: 'security' | 'bug' | 'performance' | 'maintainability' | 'testing';
  file: string;
  line: number;
  title: string;
  explanation: string;
  suggestion: string;
  patch?: string;
}

interface AgentReview {
  verdict: 'approve' | 'request_changes' | 'comment';
  riskLevel: 'low' | 'medium' | 'high';
  summary: string;
  findings: ReviewFinding[];
}

const API_URL = process.env.CI_API_V4_URL || 'https://gitlab.com/api/v4';
const PROJECT_ID = encodeURIComponent(process.env.CI_PROJECT_ID || '');
const MR_IID = process.env.CI_MERGE_REQUEST_IID || '';
const GITLAB_TOKEN = process.env.GITLAB_TOKEN || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

if (!PROJECT_ID || !MR_IID || !GITLAB_TOKEN || !GEMINI_API_KEY) {
  throw new Error('Missing required env vars: CI_PROJECT_ID, CI_MERGE_REQUEST_IID, GITLAB_TOKEN, GEMINI_API_KEY');
}

const gitlabHeaders = {
  'PRIVATE-TOKEN': GITLAB_TOKEN,
  'Content-Type': 'application/json',
};

function annotateDiffWithLineNumbers(diffText: string): string {
  let newLine = 0;
  let oldLine = 0;
  return diffText
    .split('\\n')
    .map((line) => {
      const match = line.match(/^@@ -(\\d+)(?:,\\d+)? \\+(\\d+)(?:,\\d+)? @@/);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
        return line;
      }
      if (line.startsWith('+')) {
        return \`[L\${newLine++}] \${line}\`;
      }
      if (line.startsWith('-')) {
        return \`[DEL:\${oldLine++}] \${line}\`;
      }
      if (line.startsWith('\\\\')) return line;
      const out = \`[L\${newLine}] \${line}\`;
      oldLine += 1;
      newLine += 1;
      return out;
    })
    .join('\\n');
}

async function fetchMergeRequestContext() {
  const mrBase = \`\${API_URL}/projects/\${PROJECT_ID}/merge_requests/\${MR_IID}\`;
  const [mrRes, diffsRes] = await Promise.all([
    fetch(mrBase, { headers: gitlabHeaders }),
    fetch(\`\${mrBase}/diffs?per_page=100\`, { headers: gitlabHeaders }),
  ]);

  if (!mrRes.ok) throw new Error(\`GitLab MR fetch failed: \${mrRes.status}\`);
  if (!diffsRes.ok) throw new Error(\`GitLab diffs fetch failed: \${diffsRes.status}\`);

  const mr = (await mrRes.json()) as GitLabMergeRequest;
  const files = (await diffsRes.json()) as GitLabDiffFile[];
  return { mr, files };
}

async function generateReview(mr: GitLabMergeRequest, files: GitLabDiffFile[]): Promise<AgentReview> {
  const ai = new GoogleGenAI({
    apiKey: GEMINI_API_KEY,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const formattedDiffs = files
    .filter((f) => !f.deleted_file && f.diff)
    .map((f) => \`### \${f.new_path}\\n\\\`\\\`\\\`diff\\n\${annotateDiffWithLineNumbers(f.diff)}\\n\\\`\\\`\\\`\`)
    .join('\\n\\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: \`MR !\${mr.iid}: \${mr.title}\\nBranches: \${mr.source_branch} -> \${mr.target_branch}\\n\\n\${mr.description || ''}\\n\\n\${formattedDiffs}\`,
    config: {
      systemInstruction:
        'You are a senior code reviewer auditing a GitLab Merge Request. Focus area: ${opts.focus}. Anchor every finding to exact file path and [L<number>] line integer.',
      thinkingConfig: { thinkingLevel: ${thinkingLevel} },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          verdict: { type: Type.STRING, enum: ['approve', 'request_changes', 'comment'] },
          riskLevel: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
          summary: { type: Type.STRING },
          findings: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                severity: { type: Type.STRING, enum: ['critical', 'major', 'minor', 'nit'] },
                category: { type: Type.STRING, enum: ['security', 'bug', 'performance', 'maintainability', 'testing'] },
                file: { type: Type.STRING },
                line: { type: Type.INTEGER },
                title: { type: Type.STRING },
                explanation: { type: Type.STRING },
                suggestion: { type: Type.STRING },
                patch: { type: Type.STRING },
              },
              required: ['severity', 'category', 'file', 'line', 'title', 'explanation', 'suggestion'],
            },
          },
        },
        required: ['verdict', 'riskLevel', 'summary', 'findings'],
      },
    },
  });

  return JSON.parse(response.text || '{}') as AgentReview;
}

async function publishReview(mr: GitLabMergeRequest, review: AgentReview) {
  const mrBase = \`\${API_URL}/projects/\${PROJECT_ID}/merge_requests/\${MR_IID}\`;
  const allowedSeverities = new Set(${severityFilter});

  for (const finding of review.findings) {
    if (!allowedSeverities.has(finding.severity)) continue;

    const body = [
      \`**[\${finding.severity.toUpperCase()}] \${finding.title}** (\${finding.category})\`,
      '',
      finding.explanation,
      '',
      \`**Fix:** \${finding.suggestion}\`,
      finding.patch ? \`\\n\\\`\\\`\\\`suggestion:-0+0\\n\${finding.patch.trim()}\\n\\\`\\\`\\\`\` : '',
    ]
      .filter(Boolean)
      .join('\\n');

    const res = await fetch(\`\${mrBase}/discussions\`, {
      method: 'POST',
      headers: gitlabHeaders,
      body: JSON.stringify({
        body,
        position: {
          position_type: 'text',
          base_sha: mr.diff_refs.base_sha,
          head_sha: mr.diff_refs.head_sha,
          start_sha: mr.diff_refs.start_sha,
          old_path: finding.file,
          new_path: finding.file,
          new_line: finding.line,
        },
      }),
    });

    if (!res.ok) {
      console.warn(\`Inline thread failed for \${finding.file}:\${finding.line} (\${res.status})\`);
    }
  }
${
  opts.postSummaryNote
    ? `
  const summaryLines = [
    \`## Automated Review Summary (\${review.verdict.toUpperCase()})\`,
    '',
    review.summary,
    '',
    \`Findings: \${review.findings.length} | Risk: \${review.riskLevel.toUpperCase()}\`,
  ];

  await fetch(\`\${mrBase}/notes\`, {
    method: 'POST',
    headers: gitlabHeaders,
    body: JSON.stringify({ body: summaryLines.join('\\n') }),
  });`
    : ''
}
}

async function main() {
  const { mr, files } = await fetchMergeRequestContext();
  if (files.length === 0) {
    console.log('No diff files to review.');
    return;
  }
  const review = await generateReview(mr, files);
  await publishReview(mr, review);
  console.log(\`Review posted for MR !\${mr.iid}: \${review.verdict} (\${review.findings.length} findings)\`);
${
  opts.failPipelineOnCritical
    ? `
  const hasCritical = review.findings.some((f) => f.severity === 'critical');
  if (hasCritical) {
    console.error('Blocking pipeline due to critical review findings.');
    process.exit(1);
  }`
    : ''
}
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;
}

export function generateGitLabCiYaml(opts: AgentTemplateOptions): string {
  return `# .gitlab-ci.yml — Automated Merge Request Code Review Agent
stages:
  - review

ai_code_review:
  stage: review
  image: node:22-alpine
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
      when: always
  variables:
    # Configure GEMINI_API_KEY and GITLAB_TOKEN in GitLab CI/CD > Variables (Masked)
    REVIEW_FOCUS: "${opts.focus}"
    REVIEW_DEPTH: "${opts.depth}"
  script:
    - npm ci --omit=dev
    - npx tsx scripts/review-agent.ts
  allow_failure: ${opts.failPipelineOnCritical ? 'false' : 'true'}
`;
}

export function generateWebhookServerTs(opts: AgentTemplateOptions): string {
  return `/**
 * Standalone GitLab Merge Request Webhook Receiver
 * Listens for GitLab Merge Request Hook events and triggers automated reviews.
 */
import crypto from 'node:crypto';
import express from 'express';

const app = express();
app.use(express.json({ limit: '2mb' }));

const WEBHOOK_SECRET = process.env.GITLAB_WEBHOOK_SECRET || '';

function verifyWebhookToken(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.post('/webhooks/gitlab', async (req, res) => {
  const token = req.header('X-Gitlab-Token') || '';
  if (!WEBHOOK_SECRET || !verifyWebhookToken(token, WEBHOOK_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized webhook request' });
  }

  const { object_kind, project, object_attributes } = req.body;
  if (object_kind !== 'merge_request') {
    return res.status(202).json({ ignored: true });
  }

  const action = object_attributes?.action;
  if (!['open', 'reopen', 'update'].includes(action)) {
    return res.status(202).json({ ignored: true, action });
  }

  // Acknowledge GitLab webhook quickly (<10s) and run review asynchronously
  res.status(202).json({
    accepted: true,
    projectId: project.id,
    mrIid: object_attributes.iid,
    focus: '${opts.focus}',
  });

  // Trigger review-agent pipeline or invoke runAgentCodeReview(...) here
});

app.listen(process.env.PORT || 8080, () => {
  console.log('GitLab review webhook server listening');
});
`;
}
