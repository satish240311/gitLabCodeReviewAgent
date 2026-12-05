import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitMerge,
  History,
  Loader2,
  Menu,
  Play,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AgentCodeStudio } from './components/AgentCodeStudio';
import { DiffViewer } from './components/DiffViewer';
import { SAMPLE_MERGE_REQUESTS } from './data/sampleMrs';
import type {
  AgentReviewResult,
  MergeRequestContext,
  PostReviewResponse,
  ReviewDepth,
  ReviewFocus,
  ReviewSeverity,
} from './types/review';

type AppView = 'workbench' | 'code' | 'history';
type SourceMode = 'sample' | 'gitlab' | 'paste';

interface StoredReviewEntry {
  review: AgentReviewResult;
  source: MergeRequestContext['source'];
  webUrl?: string;
}

function isSafeHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatVerdictLabel(verdict: AgentReviewResult['verdict']): {
  label: string;
  textClass: string;
} {
  if (verdict === 'approve') {
    return { label: 'Approve', textClass: 'text-emerald-400' };
  }
  if (verdict === 'request_changes') {
    return { label: 'Request Changes', textClass: 'text-rose-400' };
  }
  return { label: 'Comment', textClass: 'text-amber-400' };
}

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function App() {
  const [view, setView] = useState<AppView>('workbench');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Source & MR state
  const [sourceMode, setSourceMode] = useState<SourceMode>('sample');
  const [activeMr, setActiveMr] = useState<MergeRequestContext>(SAMPLE_MERGE_REQUESTS[0]);

  // GitLab fetch inputs (token stays strictly in memory)
  const [gitlabMrUrl, setGitlabMrUrl] = useState('');
  const [gitlabBaseUrl, setGitlabBaseUrl] = useState('https://gitlab.com');
  const [gitlabProjectId, setGitlabProjectId] = useState('');
  const [gitlabMrIid, setGitlabMrIid] = useState('');
  const [gitlabToken, setGitlabToken] = useState('');
  const [useAdvancedGitLabFields, setUseAdvancedGitLabFields] = useState(false);
  const [hasServerGitLabToken, setHasServerGitLabToken] = useState(false);

  // Paste diff inputs
  const [pasteTitle, setPasteTitle] = useState('feat: update API validation middleware');
  const [pasteSourceBranch, setPasteSourceBranch] = useState('feat/validation');
  const [pasteTargetBranch, setPasteTargetBranch] = useState('main');
  const [pasteDiffText, setPasteDiffText] = useState('');

  // Agent review configuration
  const [focus, setFocus] = useState<ReviewFocus>('all');
  const [depth, setDepth] = useState<ReviewDepth>('standard');
  const [customRules, setCustomRules] = useState('');
  const [showRulesInput, setShowRulesInput] = useState(false);

  // Execution & result state
  const [isLoadingMr, setIsLoadingMr] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);
  const [isPostingGitLab, setIsPostingGitLab] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reviewResult, setReviewResult] = useState<AgentReviewResult | null>(null);
  const [postOutcome, setPostOutcome] = useState<PostReviewResponse | null>(null);

  // Diff filtering & selection
  const [severityFilter, setSeverityFilter] = useState<ReviewSeverity | 'all'>('all');
  const [activeFileFilter, setActiveFileFilter] = useState<string | null>(null);
  const [selectedFindingIds, setSelectedFindingIds] = useState<Set<string>>(new Set());
  const [postSummaryNote, setPostSummaryNote] = useState(true);

  // History
  const [history, setHistory] = useState<StoredReviewEntry[]>([]);

  useEffect(() => {
    fetch('/api/config/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.hasServerGitLabToken === 'boolean') {
          setHasServerGitLabToken(data.hasServerGitLabToken);
        }
      })
      .catch(() => {});

    fetch('/api/reviews')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.reviews)) {
          setHistory(data.reviews);
        }
      })
      .catch(() => {});
  }, []);

  const filteredFindings = useMemo(() => {
    if (!reviewResult) return [];
    return reviewResult.findings.filter((f) => {
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      if (activeFileFilter && f.file !== activeFileFilter) return false;
      return true;
    });
  }, [reviewResult, severityFilter, activeFileFilter]);

  function selectSampleMr(sample: MergeRequestContext) {
    setActiveMr(sample);
    setReviewResult(null);
    setPostOutcome(null);
    setErrorMessage(null);
    setActiveFileFilter(null);
    setSeverityFilter('all');
  }

  async function handleFetchGitLabMr(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setPostOutcome(null);
    setIsLoadingMr(true);

    try {
      const payload = useAdvancedGitLabFields
        ? {
            gitlabUrl: gitlabBaseUrl,
            projectId: gitlabProjectId,
            mrIid: gitlabMrIid,
            token: gitlabToken || undefined,
          }
        : {
            mrUrl: gitlabMrUrl,
            token: gitlabToken || undefined,
          };

      const res = await fetch('/api/gitlab/mr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load GitLab Merge Request.');
      }

      setActiveMr(data.mr);
      setReviewResult(null);
      setActiveFileFilter(null);
      setSeverityFilter('all');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to fetch Merge Request.');
    } finally {
      setIsLoadingMr(false);
    }
  }

  async function handleParsePastedDiff(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setPostOutcome(null);
    setIsLoadingMr(true);

    try {
      const res = await fetch('/api/diff/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawDiff: pasteDiffText,
          title: pasteTitle,
          sourceBranch: pasteSourceBranch,
          targetBranch: pasteTargetBranch,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to parse diff.');
      }

      setActiveMr(data.mr);
      setReviewResult(null);
      setActiveFileFilter(null);
      setSeverityFilter('all');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to parse diff.');
    } finally {
      setIsLoadingMr(false);
    }
  }

  async function handleRunReview() {
    setErrorMessage(null);
    setPostOutcome(null);
    setIsReviewing(true);

    try {
      const res = await fetch('/api/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mr: activeMr,
          focus,
          depth,
          customRules: customRules.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Agent review request failed.');
      }

      const review = data.review as AgentReviewResult;
      setReviewResult(review);
      setSeverityFilter('all');
      setSelectedFindingIds(
        new Set(
          review.findings
            .filter((f) => f.severity === 'critical' || f.severity === 'major')
            .map((f) => f.id)
        )
      );

      setHistory((prev) => [
        { review, source: activeMr.source, webUrl: activeMr.webUrl },
        ...prev.slice(0, 24),
      ]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Code review failed.');
    } finally {
      setIsReviewing(false);
    }
  }

  async function handlePostToGitLab() {
    if (!reviewResult || activeMr.source !== 'gitlab' || !activeMr.gitlabUrl || !activeMr.projectId || !activeMr.iid) {
      return;
    }

    setErrorMessage(null);
    setPostOutcome(null);
    setIsPostingGitLab(true);

    try {
      const findingsToPost = reviewResult.findings.filter((f) => selectedFindingIds.has(f.id));
      const res = await fetch('/api/gitlab/post-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gitlabUrl: activeMr.gitlabUrl,
          projectId: activeMr.projectId,
          mrIid: activeMr.iid,
          token: gitlabToken || undefined,
          diffRefs: activeMr.diffRefs,
          review: reviewResult,
          findingsToPost,
          postSummary: postSummaryNote,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to publish review comments to GitLab.');
      }

      setPostOutcome(data.outcome as PostReviewResponse);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to post review.');
    } finally {
      setIsPostingGitLab(false);
    }
  }

  function toggleFindingSelection(id: string) {
    setSelectedFindingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const breadcrumbText =
    view === 'workbench'
      ? `${activeMr.projectId || 'Local Patch'}${activeMr.iid ? ` / !${activeMr.iid}` : ''}`
      : view === 'code'
        ? 'Agent Code & CI/CD Kit'
        : 'Review History';

  const canPostToGitLab =
    Boolean(reviewResult) &&
    activeMr.source === 'gitlab' &&
    Boolean(activeMr.projectId && activeMr.iid && activeMr.gitlabUrl);

  const verdictStyle = reviewResult ? formatVerdictLabel(reviewResult.verdict) : null;

  return (
    <div className="min-h-screen flex bg-[#0B1120] text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-slate-800 bg-[#0D1526] shrink-0">
        <div className="h-14 px-5 flex items-center border-b border-slate-800">
          <button
            type="button"
            onClick={() => setView('workbench')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0"
          >
            <GitMerge className="h-5 w-5 text-[#FC6D26] shrink-0" />
            <span className="font-display text-base font-bold tracking-tight text-white">
              MergeLens
            </span>
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          <button
            type="button"
            onClick={() => setView('workbench')}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              view === 'workbench'
                ? 'bg-[#17233D] text-white'
                : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
            }`}
          >
            <FileDiff className="h-4 w-4 shrink-0" />
            Review Workbench
          </button>
          <button
            type="button"
            onClick={() => setView('code')}
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              view === 'code'
                ? 'bg-[#17233D] text-white'
                : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
            }`}
          >
            <Code2 className="h-4 w-4 shrink-0" />
            Agent Code &amp; CI
          </button>
          <button
            type="button"
            onClick={() => setView('history')}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
              view === 'history'
                ? 'bg-[#17233D] text-white'
                : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <History className="h-4 w-4 shrink-0" />
              Review History
            </span>
            {history.length > 0 && (
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {history.length}
              </span>
            )}
          </button>
        </nav>

        <div className="p-4 border-t border-slate-800 space-y-2">
          <p className="text-xs font-medium text-slate-300">Webhook Endpoint</p>
          <p className="font-mono text-[11px] text-slate-400 break-all">
            POST /api/webhook/gitlab
          </p>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-[#0D1526] border-r border-slate-800 flex flex-col z-50">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="font-display text-base font-bold text-white flex items-center gap-2">
                <GitMerge className="h-5 w-5 text-[#FC6D26]" />
                MergeLens
              </span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-2 text-slate-400 hover:text-white"
                aria-label="Close navigation"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              <button
                type="button"
                onClick={() => {
                  setView('workbench');
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-md ${
                  view === 'workbench' ? 'bg-[#17233D] text-white' : 'text-slate-400'
                }`}
              >
                <FileDiff className="h-4 w-4" />
                Review Workbench
              </button>
              <button
                type="button"
                onClick={() => {
                  setView('code');
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-md ${
                  view === 'code' ? 'bg-[#17233D] text-white' : 'text-slate-400'
                }`}
              >
                <Code2 className="h-4 w-4" />
                Agent Code &amp; CI
              </button>
              <button
                type="button"
                onClick={() => {
                  setView('history');
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-md ${
                  view === 'history' ? 'bg-[#17233D] text-white' : 'text-slate-400'
                }`}
              >
                <History className="h-4 w-4" />
                Review History
              </button>
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb on left + 1 primary action on right */}
        <header className="h-14 px-4 sm:px-6 border-b border-slate-800 bg-[#0D1526]/80 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-400 hover:text-white"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-xs sm:text-sm text-slate-400 min-w-0 truncate">
              <span className="hidden sm:inline text-slate-500">GitLab Agent</span>
              <span className="hidden sm:inline text-slate-600">/</span>
              <span className="font-mono text-slate-200 truncate">{breadcrumbText}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {view === 'workbench' ? (
              <button
                type="button"
                onClick={handleRunReview}
                disabled={isReviewing || activeMr.files.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#E24329] rounded-md hover:bg-[#FC6D26] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                {isReviewing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {isReviewing ? 'Reviewing Diff...' : 'Run Agent Review'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setView('workbench')}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-slate-100 bg-[#17233D] border border-slate-700 rounded-md hover:border-slate-500 transition-colors whitespace-nowrap shrink-0"
              >
                Open Workbench
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto">
          {view === 'code' && <AgentCodeStudio />}

          {view === 'history' && (
            <div className="space-y-5">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-xl font-semibold text-slate-100">Review History</h1>
                <p className="text-sm text-slate-400 mt-1">
                  Completed Merge Request reviews from the current server session.
                </p>
              </div>

              {history.length === 0 ? (
                <div className="border border-slate-800 bg-[#0F172A] rounded-lg p-10 text-center space-y-3">
                  <p className="text-sm text-slate-300">No reviews recorded yet.</p>
                  <p className="text-xs text-slate-500">
                    Run a review in the workbench or trigger a webhook to populate history.
                  </p>
                  <button
                    type="button"
                    onClick={() => setView('workbench')}
                    className="mt-2 inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#E24329] rounded-md hover:bg-[#FC6D26] transition-colors"
                  >
                    Go to Review Workbench
                  </button>
                </div>
              ) : (
                <div className="border border-slate-800 bg-[#0F172A] rounded-lg overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 bg-[#131D33] text-xs font-medium text-slate-400">
                        <th className="px-4 py-3">Merge Request</th>
                        <th className="px-4 py-3">Branches</th>
                        <th className="px-4 py-3">Verdict</th>
                        <th className="px-4 py-3 text-right">Findings</th>
                        <th className="px-4 py-3 text-right">Files</th>
                        <th className="px-4 py-3 text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-sm">
                      {history.map((entry) => {
                        const v = formatVerdictLabel(entry.review.verdict);
                        return (
                          <tr
                            key={entry.review.reviewId}
                            onClick={() => {
                              setReviewResult(entry.review);
                              setView('workbench');
                            }}
                            className="h-11 hover:bg-[#131D33]/70 cursor-pointer transition-colors"
                          >
                            <td className="px-4 py-2.5 font-medium text-slate-100 max-w-xs truncate">
                              {entry.review.mrTitle}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-400 whitespace-nowrap">
                              {entry.review.sourceBranch} → {entry.review.targetBranch}
                            </td>
                            <td className={`px-4 py-2.5 text-xs font-semibold ${v.textClass} whitespace-nowrap`}>
                              {v.label}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-200">
                              {entry.review.stats.totalFindings}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-400">
                              {entry.review.stats.filesReviewed}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                              {formatTimestamp(entry.review.createdAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {view === 'workbench' && (
            <div className="space-y-6">
              {/* Source Loader & Review Controls */}
              <section className="border border-slate-800 bg-[#0F172A] rounded-lg p-4 sm:p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="inline-flex items-center p-1 bg-[#0B1120] border border-slate-800 rounded-md self-start">
                    <button
                      type="button"
                      onClick={() => setSourceMode('sample')}
                      className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                        sourceMode === 'sample'
                          ? 'bg-[#1E293B] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Sample MRs
                    </button>
                    <button
                      type="button"
                      onClick={() => setSourceMode('gitlab')}
                      className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                        sourceMode === 'gitlab'
                          ? 'bg-[#1E293B] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Fetch GitLab MR
                    </button>
                    <button
                      type="button"
                      onClick={() => setSourceMode('paste')}
                      className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                        sourceMode === 'paste'
                          ? 'bg-[#1E293B] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Paste Unified Diff
                    </button>
                  </div>

                  {/* Agent Focus & Depth Controls */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <select
                      aria-label="Review focus"
                      value={focus}
                      onChange={(e) => setFocus(e.target.value as ReviewFocus)}
                      className="h-9 px-3 text-xs bg-[#0B1120] border border-slate-800 rounded-md text-slate-200 focus:outline-none focus:border-[#FC6D26]"
                    >
                      <option value="all">Focus: Comprehensive</option>
                      <option value="security">Focus: Security</option>
                      <option value="bugs">Focus: Logic &amp; Bugs</option>
                      <option value="performance">Focus: Performance</option>
                      <option value="architecture">Focus: Architecture</option>
                    </select>

                    <select
                      aria-label="Reasoning depth"
                      value={depth}
                      onChange={(e) => setDepth(e.target.value as ReviewDepth)}
                      className="h-9 px-3 text-xs bg-[#0B1120] border border-slate-800 rounded-md text-slate-200 focus:outline-none focus:border-[#FC6D26]"
                    >
                      <option value="standard">Depth: Standard</option>
                      <option value="deep">Depth: Deep Audit</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => setShowRulesInput((v) => !v)}
                      className={`inline-flex items-center gap-1.5 h-9 px-3 text-xs border rounded-md transition-colors whitespace-nowrap ${
                        showRulesInput || customRules.trim()
                          ? 'border-[#FC6D26]/60 bg-[#FC6D26]/10 text-slate-100'
                          : 'border-slate-800 bg-[#0B1120] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Team Rules
                    </button>
                  </div>
                </div>

                {showRulesInput && (
                  <div className="pt-1">
                    <input
                      type="text"
                      value={customRules}
                      onChange={(e) => setCustomRules(e.target.value)}
                      placeholder="Optional repo guidelines (e.g., Enforce parameterized SQL, require Zod validation on route handlers)"
                      className="w-full h-9 px-3 text-xs bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#FC6D26]"
                    />
                  </div>
                )}

                {sourceMode === 'sample' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    {SAMPLE_MERGE_REQUESTS.map((sample) => {
                      const isActive =
                        activeMr.source === 'sample' && activeMr.iid === sample.iid;
                      return (
                        <button
                          key={sample.iid}
                          type="button"
                          onClick={() => selectSampleMr(sample)}
                          className={`text-left p-3.5 rounded-md border transition-colors ${
                            isActive
                              ? 'border-[#FC6D26] bg-[#131D33]'
                              : 'border-slate-800 bg-[#0B1120] hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                            <span className="font-mono">
                              {sample.projectId} · !{sample.iid}
                            </span>
                            <span className="font-mono tabular-nums">
                              {sample.files.length} files
                            </span>
                          </div>
                          <p className="mt-1 text-sm font-medium text-slate-100 truncate">
                            {sample.title}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}

                {sourceMode === 'gitlab' && (
                  <form onSubmit={handleFetchGitLabMr} className="space-y-3 pt-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-400">
                        Fetch live diffs from any public or private GitLab Merge Request
                      </span>
                      <button
                        type="button"
                        onClick={() => setUseAdvancedGitLabFields((v) => !v)}
                        className="text-xs text-[#FC6D26] hover:underline"
                      >
                        {useAdvancedGitLabFields ? 'Use MR URL instead' : 'Specify Host + Project ID'}
                      </button>
                    </div>

                    {!useAdvancedGitLabFields ? (
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                        <input
                          type="url"
                          required
                          value={gitlabMrUrl}
                          onChange={(e) => setGitlabMrUrl(e.target.value)}
                          placeholder="https://gitlab.com/group/project/-/merge_requests/123"
                          className="lg:col-span-6 h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#FC6D26]"
                        />
                        <input
                          type="password"
                          value={gitlabToken}
                          onChange={(e) => setGitlabToken(e.target.value)}
                          placeholder={
                            hasServerGitLabToken
                              ? 'GitLab Token (server token configured; optional override)'
                              : 'GitLab Access Token (optional for public MRs)'
                          }
                          className="lg:col-span-4 h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#FC6D26]"
                        />
                        <button
                          type="submit"
                          disabled={isLoadingMr}
                          className="lg:col-span-2 h-10 px-4 text-xs font-medium text-white bg-[#1E293B] border border-slate-700 rounded-md hover:bg-slate-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          {isLoadingMr ? 'Fetching...' : 'Load MR'}
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                        <input
                          type="url"
                          required
                          value={gitlabBaseUrl}
                          onChange={(e) => setGitlabBaseUrl(e.target.value)}
                          placeholder="https://gitlab.com"
                          className="md:col-span-3 h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                        />
                        <input
                          type="text"
                          required
                          value={gitlabProjectId}
                          onChange={(e) => setGitlabProjectId(e.target.value)}
                          placeholder="group/repo or project ID"
                          className="md:col-span-3 h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                        />
                        <input
                          type="number"
                          min={1}
                          required
                          value={gitlabMrIid}
                          onChange={(e) => setGitlabMrIid(e.target.value)}
                          placeholder="MR IID"
                          className="md:col-span-2 h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                        />
                        <input
                          type="password"
                          value={gitlabToken}
                          onChange={(e) => setGitlabToken(e.target.value)}
                          placeholder="GitLab Token (optional)"
                          className="md:col-span-2 h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                        />
                        <button
                          type="submit"
                          disabled={isLoadingMr}
                          className="md:col-span-2 h-10 px-4 text-xs font-medium text-white bg-[#1E293B] border border-slate-700 rounded-md hover:bg-slate-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          {isLoadingMr ? 'Fetching...' : 'Load MR'}
                        </button>
                      </div>
                    )}
                  </form>
                )}

                {sourceMode === 'paste' && (
                  <form onSubmit={handleParsePastedDiff} className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={pasteTitle}
                        onChange={(e) => setPasteTitle(e.target.value)}
                        placeholder="Merge Request title"
                        className="h-9 px-3 text-xs bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                      />
                      <input
                        type="text"
                        value={pasteSourceBranch}
                        onChange={(e) => setPasteSourceBranch(e.target.value)}
                        placeholder="Source branch"
                        className="h-9 px-3 text-xs font-mono bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                      />
                      <input
                        type="text"
                        value={pasteTargetBranch}
                        onChange={(e) => setPasteTargetBranch(e.target.value)}
                        placeholder="Target branch"
                        className="h-9 px-3 text-xs font-mono bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
                      />
                    </div>
                    <textarea
                      rows={5}
                      required
                      value={pasteDiffText}
                      onChange={(e) => setPasteDiffText(e.target.value)}
                      placeholder="Paste unified git diff output (e.g. diff --git a/src/app.ts b/src/app.ts ...)"
                      className="w-full p-3 text-xs font-mono bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#FC6D26]"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={isLoadingMr}
                        className="h-9 px-4 text-xs font-medium text-white bg-[#1E293B] border border-slate-700 rounded-md hover:bg-slate-700 disabled:opacity-50 transition-colors"
                      >
                        {isLoadingMr ? 'Parsing...' : 'Load Pasted Diff'}
                      </button>
                    </div>
                  </form>
                )}
              </section>

              {errorMessage && (
                <div
                  role="alert"
                  className="border border-rose-900/70 bg-rose-950/35 rounded-lg p-4 flex items-start gap-3 text-sm text-rose-200"
                >
                  <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">{errorMessage}</p>
                </div>
              )}

              {/* Active Merge Request Header */}
              <section className="border border-slate-800 bg-[#0F172A] rounded-lg p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h1 className="text-lg sm:text-xl font-semibold text-slate-100 tracking-tight">
                    {activeMr.title}
                  </h1>
                  {isSafeHttpUrl(activeMr.webUrl) && (
                    <a
                      href={activeMr.webUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                    >
                      View in GitLab
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5 font-mono text-slate-300">
                    <GitBranch className="h-3.5 w-3.5 text-slate-500" />
                    {activeMr.sourceBranch} → {activeMr.targetBranch}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{activeMr.authorName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{activeMr.files.length} changed files</span>
                </div>

                {activeMr.description && (
                  <p className="pt-1 text-sm text-slate-400 leading-relaxed max-w-3xl">
                    {activeMr.description}
                  </p>
                )}
              </section>

              {/* Loading Skeleton during Review */}
              {isReviewing && (
                <section className="border border-slate-800 bg-[#0F172A] rounded-lg p-5 space-y-4">
                  <div className="flex items-center gap-3 text-sm font-medium text-slate-200">
                    <Loader2 className="h-4 w-4 animate-spin text-[#FC6D26]" />
                    Inspecting {activeMr.files.length} diff files with code review agent...
                  </div>
                  <div className="space-y-2.5 animate-pulse">
                    <div className="h-4 bg-slate-800 rounded w-3/4" />
                    <div className="h-4 bg-slate-800 rounded w-1/2" />
                  </div>
                </section>
              )}

              {/* Agent Review Summary & Controls */}
              {!isReviewing && reviewResult && verdictStyle && (
                <section className="border border-slate-800 bg-[#0F172A] rounded-lg p-5 space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-slate-800 pb-4">
                    <div className="space-y-2 max-w-3xl">
                      <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
                        <span className={`font-semibold text-sm ${verdictStyle.textClass}`}>
                          {verdictStyle.label}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">Risk: {reviewResult.riskLevel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {reviewResult.stats.totalFindings} findings
                        </span>
                      </div>
                      <p className="text-sm text-slate-200 leading-relaxed">
                        {reviewResult.summary}
                      </p>
                    </div>

                    <div className="grid grid-cols-4 gap-3 shrink-0 border border-slate-800 bg-[#0B1120] rounded-md px-4 py-2.5 text-center">
                      <div>
                        <div className="text-[11px] text-slate-400">Critical</div>
                        <div className="font-mono text-base font-semibold tabular-nums text-rose-400">
                          {reviewResult.stats.critical}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-400">Major</div>
                        <div className="font-mono text-base font-semibold tabular-nums text-amber-400">
                          {reviewResult.stats.major}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-400">Minor</div>
                        <div className="font-mono text-base font-semibold tabular-nums text-sky-400">
                          {reviewResult.stats.minor}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-400">Nit</div>
                        <div className="font-mono text-base font-semibold tabular-nums text-slate-300">
                          {reviewResult.stats.nit}
                        </div>
                      </div>
                    </div>
                  </div>

                  {reviewResult.keyStrengths.length > 0 && (
                    <div className="space-y-1.5">
                      <h3 className="text-xs font-medium text-slate-400">
                        Positive observations
                      </h3>
                      <ul className="space-y-1 text-xs sm:text-sm text-slate-300">
                        {reviewResult.keyStrengths.map((item, idx) => (
                          <li key={idx} className="flex items-start gap-2">
                            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Severity Filter & GitLab Post Bar */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B1120] border border-slate-800 rounded-md self-start">
                      {(['all', 'critical', 'major', 'minor', 'nit'] as const).map((sev) => (
                        <button
                          key={sev}
                          type="button"
                          onClick={() => setSeverityFilter(sev)}
                          className={`px-2.5 py-1 text-xs font-medium rounded capitalize transition-colors ${
                            severityFilter === sev
                              ? 'bg-[#1E293B] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {sev}
                        </button>
                      ))}
                    </div>

                    {canPostToGitLab && (
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={postSummaryNote}
                            onChange={(e) => setPostSummaryNote(e.target.checked)}
                            className="h-4 w-4 rounded border-slate-700 bg-[#0B1120] accent-[#FC6D26]"
                          />
                          Include MR summary note
                        </label>
                        <button
                          type="button"
                          onClick={handlePostToGitLab}
                          disabled={isPostingGitLab}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#1E293B] border border-slate-700 rounded-md hover:border-[#FC6D26] disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          {isPostingGitLab ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          Post {selectedFindingIds.size} Inline Threads to GitLab
                        </button>
                      </div>
                    )}
                  </div>

                  {postOutcome && (
                    <div className="border border-slate-700 bg-[#0B1120] rounded-md p-3 text-xs text-slate-200 space-y-1">
                      <p className="font-medium flex items-center gap-2">
                        <ShieldAlert className="h-4 w-4 text-[#FC6D26]" />
                        GitLab publish result: {postOutcome.discussionsPosted} inline threads posted
                        {postOutcome.summaryPosted ? ', summary note posted' : ''}
                        {postOutcome.discussionsFailed > 0
                          ? `, ${postOutcome.discussionsFailed} skipped`
                          : ''}
                      </p>
                      {postOutcome.errors.length > 0 && (
                        <ul className="text-slate-400 space-y-0.5 pl-6 list-disc">
                          {postOutcome.errors.map((err, i) => (
                            <li key={i}>{err}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* File Filter Strip */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setActiveFileFilter(null)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                    activeFileFilter === null
                      ? 'bg-[#17233D] border-slate-700 text-white'
                      : 'bg-[#0F172A] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  All files ({activeMr.files.length})
                </button>
                {activeMr.files.map((file) => (
                  <button
                    key={file.new_path}
                    type="button"
                    onClick={() => setActiveFileFilter(file.new_path)}
                    className={`px-3 py-1.5 text-xs font-mono rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                      activeFileFilter === file.new_path
                        ? 'bg-[#17233D] border-slate-700 text-white'
                        : 'bg-[#0F172A] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {file.new_path}
                  </button>
                ))}
              </div>

              {/* Unified Diff Viewer with Inline Findings */}
              <DiffViewer
                files={activeMr.files}
                findings={filteredFindings}
                selectedFindingIds={selectedFindingIds}
                onToggleSelectFinding={toggleFindingSelection}
                activeFileFilter={activeFileFilter}
                canSelectForGitLab={canPostToGitLab}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
