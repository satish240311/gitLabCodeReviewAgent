export type ReviewSeverity = 'critical' | 'major' | 'minor' | 'nit';

export type ReviewCategory =
  | 'security'
  | 'bug'
  | 'performance'
  | 'maintainability'
  | 'testing';

export type ReviewVerdict = 'approve' | 'request_changes' | 'comment';

export type ReviewFocus = 'all' | 'security' | 'bugs' | 'performance' | 'architecture';

export type ReviewDepth = 'standard' | 'deep';

export interface GitLabDiffRefs {
  base_sha: string;
  head_sha: string;
  start_sha: string;
}

export interface GitLabFileDiff {
  old_path: string;
  new_path: string;
  new_file: boolean;
  renamed_file: boolean;
  deleted_file: boolean;
  diff: string;
}

export interface MergeRequestContext {
  id?: number;
  iid?: number;
  projectId?: string;
  gitlabUrl?: string;
  title: string;
  description: string;
  authorName: string;
  sourceBranch: string;
  targetBranch: string;
  webUrl?: string;
  diffRefs?: GitLabDiffRefs;
  files: GitLabFileDiff[];
  source: 'gitlab' | 'sample' | 'paste';
}

export interface ReviewFinding {
  id: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  file: string;
  line: number;
  endLine?: number;
  title: string;
  explanation: string;
  suggestion: string;
  patch?: string;
}

export interface AgentReviewResult {
  reviewId: string;
  createdAt: string;
  mrTitle: string;
  sourceBranch: string;
  targetBranch: string;
  model: string;
  verdict: ReviewVerdict;
  summary: string;
  riskLevel: 'low' | 'medium' | 'high';
  keyStrengths: string[];
  findings: ReviewFinding[];
  stats: {
    filesReviewed: number;
    totalFindings: number;
    critical: number;
    major: number;
    minor: number;
    nit: number;
  };
}

export interface PostReviewResponse {
  summaryPosted: boolean;
  summaryNoteUrl?: string;
  discussionsPosted: number;
  discussionsFailed: number;
  errors: string[];
}
