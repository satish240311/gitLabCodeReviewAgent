import dns from 'node:dns/promises';
import net from 'node:net';
import type {
  AgentReviewResult,
  GitLabDiffRefs,
  GitLabFileDiff,
  MergeRequestContext,
  PostReviewResponse,
  ReviewFinding,
} from '../src/types/review.ts';

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    if (normalized.startsWith('::ffff:')) {
      return isPrivateIp(normalized.slice(7));
    }
    return false;
  }

  return true;
}

export async function validateGitLabOrigin(rawBaseUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl.trim());
  } catch {
    throw new Error('Invalid GitLab base URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('GitLab URL must use https://.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Credentials must not be embedded in the GitLab URL.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('Private or local GitLab hostnames are not permitted.');
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateIp(hostname)) {
      throw new Error('Private or loopback IP addresses are not permitted.');
    }
  } else {
    const records = await dns.lookup(hostname, { all: true });
    if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
      throw new Error('GitLab hostname resolved to a restricted network address.');
    }
  }

  return parsed.origin;
}

export function parseMergeRequestInput(input: {
  mrUrl?: string;
  gitlabUrl?: string;
  projectId?: string;
  mrIid?: string | number;
}): { baseUrl: string; projectId: string; mrIid: number } {
  if (input.mrUrl && input.mrUrl.trim().length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(input.mrUrl.trim());
    } catch {
      throw new Error('Invalid Merge Request URL.');
    }
    const match = parsed.pathname.match(/^\/(.+?)\/-\/merge_requests\/(\d+)\/?/);
    if (!match) {
      throw new Error(
        'URL must match a GitLab Merge Request path (e.g. https://gitlab.com/group/project/-/merge_requests/123).'
      );
    }
    return {
      baseUrl: parsed.origin,
      projectId: match[1],
      mrIid: Number(match[2]),
    };
  }

  const baseUrl = (input.gitlabUrl || 'https://gitlab.com').trim();
  const projectId = (input.projectId || '').trim().replace(/^\/+|\/+$/g, '');
  const mrIid = Number(input.mrIid);

  if (!projectId) {
    throw new Error('Project ID or namespace/repo path is required.');
  }
  if (!Number.isInteger(mrIid) || mrIid <= 0) {
    throw new Error('Merge Request IID must be a positive integer.');
  }

  return { baseUrl, projectId, mrIid };
}

function buildGitLabHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const cleanToken = token?.trim();
  if (cleanToken) {
    headers['PRIVATE-TOKEN'] = cleanToken;
  }
  return headers;
}

export async function fetchGitLabMergeRequest(params: {
  mrUrl?: string;
  gitlabUrl?: string;
  projectId?: string;
  mrIid?: string | number;
  token?: string;
}): Promise<MergeRequestContext> {
  const parsed = parseMergeRequestInput(params);
  const safeOrigin = await validateGitLabOrigin(parsed.baseUrl);
  const encodedProject = encodeURIComponent(parsed.projectId);
  const headers = buildGitLabHeaders(params.token || process.env.GITLAB_TOKEN);

  const mrEndpoint = `${safeOrigin}/api/v4/projects/${encodedProject}/merge_requests/${parsed.mrIid}`;
  const diffsEndpoint = `${safeOrigin}/api/v4/projects/${encodedProject}/merge_requests/${parsed.mrIid}/diffs?per_page=100`;

  const mrRes = await fetch(mrEndpoint, {
    headers,
    signal: AbortSignal.timeout(15000),
  });

  if (!mrRes.ok) {
    const errText = await mrRes.text().catch(() => '');
    if (mrRes.status === 401 || mrRes.status === 403) {
      throw new Error(
        'GitLab rejected the request (401/403). For private repositories, provide a GitLab Access Token with read_api/api scope.'
      );
    }
    if (mrRes.status === 404) {
      throw new Error(
        'Merge Request not found (404). Verify the project path, MR IID, and repository visibility.'
      );
    }
    throw new Error(`GitLab API error (${mrRes.status}): ${errText.slice(0, 180)}`);
  }

  const mrData = (await mrRes.json()) as {
    id: number;
    iid: number;
    title: string;
    description?: string;
    source_branch: string;
    target_branch: string;
    web_url?: string;
    author?: { name?: string; username?: string };
    diff_refs?: GitLabDiffRefs;
  };

  const diffsRes = await fetch(diffsEndpoint, {
    headers,
    signal: AbortSignal.timeout(15000),
  });

  let files: GitLabFileDiff[] = [];
  if (diffsRes.ok) {
    const diffsData = (await diffsRes.json()) as GitLabFileDiff[];
    if (Array.isArray(diffsData)) {
      files = diffsData.map((d) => ({
        old_path: d.old_path,
        new_path: d.new_path,
        new_file: Boolean(d.new_file),
        renamed_file: Boolean(d.renamed_file),
        deleted_file: Boolean(d.deleted_file),
        diff: d.diff || '',
      }));
    }
  } else {
    const changesRes = await fetch(`${mrEndpoint}/changes`, {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (changesRes.ok) {
      const changesData = (await changesRes.json()) as { changes?: GitLabFileDiff[] };
      files = (changesData.changes || []).map((d) => ({
        old_path: d.old_path,
        new_path: d.new_path,
        new_file: Boolean(d.new_file),
        renamed_file: Boolean(d.renamed_file),
        deleted_file: Boolean(d.deleted_file),
        diff: d.diff || '',
      }));
    }
  }

  return {
    id: mrData.id,
    iid: mrData.iid,
    projectId: parsed.projectId,
    gitlabUrl: safeOrigin,
    title: mrData.title,
    description: mrData.description || '',
    authorName: mrData.author?.name || mrData.author?.username || 'GitLab Author',
    sourceBranch: mrData.source_branch,
    targetBranch: mrData.target_branch,
    webUrl: mrData.web_url,
    diffRefs: mrData.diff_refs,
    files,
    source: 'gitlab',
  };
}

function formatFindingBody(finding: ReviewFinding): string {
  const severityLabel = finding.severity.toUpperCase();
  const lines = [
    `**[${severityLabel}] ${finding.title}** (${finding.category})`,
    '',
    finding.explanation,
    '',
    `**Recommendation:** ${finding.suggestion}`,
  ];
  if (finding.patch && finding.patch.trim()) {
    lines.push('', '```suggestion:-0+0', finding.patch.trim(), '```');
  }
  return lines.join('\n');
}

function formatSummaryNote(review: AgentReviewResult): string {
  const verdictLabel =
    review.verdict === 'approve'
      ? 'Approve'
      : review.verdict === 'request_changes'
        ? 'Changes Requested'
        : 'Comment';

  const lines = [
    `## Automated Code Review Summary`,
    '',
    `**Decision:** ${verdictLabel} | **Risk:** ${review.riskLevel.toUpperCase()} | **Findings:** ${review.stats.totalFindings} (${review.stats.critical} critical, ${review.stats.major} major, ${review.stats.minor} minor, ${review.stats.nit} nit)`,
    '',
    review.summary,
  ];

  if (review.keyStrengths.length > 0) {
    lines.push('', '### Positive Observations');
    for (const s of review.keyStrengths) {
      lines.push(`- ${s}`);
    }
  }

  if (review.findings.length > 0) {
    lines.push('', '### Findings Overview');
    for (const f of review.findings) {
      lines.push(`- **[${f.severity.toUpperCase()}]** \`${f.file}:${f.line}\` — ${f.title}`);
    }
  }

  return lines.join('\n');
}

export async function postReviewToGitLab(params: {
  gitlabUrl: string;
  projectId: string;
  mrIid: number;
  token?: string;
  diffRefs?: GitLabDiffRefs;
  review: AgentReviewResult;
  findingsToPost: ReviewFinding[];
  postSummary: boolean;
}): Promise<PostReviewResponse> {
  const effectiveToken = (params.token || process.env.GITLAB_TOKEN || '').trim();
  if (!effectiveToken) {
    throw new Error('A GitLab Access Token with api scope is required to post comments.');
  }

  const safeOrigin = await validateGitLabOrigin(params.gitlabUrl);
  const encodedProject = encodeURIComponent(params.projectId);
  const headers = buildGitLabHeaders(effectiveToken);
  const baseMrApi = `${safeOrigin}/api/v4/projects/${encodedProject}/merge_requests/${params.mrIid}`;

  const result: PostReviewResponse = {
    summaryPosted: false,
    discussionsPosted: 0,
    discussionsFailed: 0,
    errors: [],
  };

  if (params.postSummary) {
    const noteRes = await fetch(`${baseMrApi}/notes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ body: formatSummaryNote(params.review) }),
      signal: AbortSignal.timeout(15000),
    });

    if (noteRes.ok) {
      result.summaryPosted = true;
    } else {
      const errText = await noteRes.text().catch(() => '');
      result.errors.push(`Summary note failed (${noteRes.status}): ${errText.slice(0, 140)}`);
    }
  }

  const refs = params.diffRefs;
  for (const finding of params.findingsToPost) {
    if (!refs?.base_sha || !refs?.head_sha || !refs?.start_sha) {
      result.discussionsFailed += 1;
      result.errors.push(`Skipped inline thread for ${finding.file}:${finding.line} (missing diff_refs).`);
      continue;
    }

    const payload = {
      body: formatFindingBody(finding),
      position: {
        position_type: 'text',
        base_sha: refs.base_sha,
        head_sha: refs.head_sha,
        start_sha: refs.start_sha,
        old_path: finding.file,
        new_path: finding.file,
        new_line: Math.max(1, finding.line),
      },
    };

    const discRes = await fetch(`${baseMrApi}/discussions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    if (discRes.ok) {
      result.discussionsPosted += 1;
    } else {
      result.discussionsFailed += 1;
      const errText = await discRes.text().catch(() => '');
      result.errors.push(
        `Inline thread ${finding.file}:${finding.line} (${discRes.status}): ${errText.slice(0, 120)}`
      );
    }
  }

  return result;
}
