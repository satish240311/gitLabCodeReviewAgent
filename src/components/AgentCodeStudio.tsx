import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, ShieldCheck, Terminal } from 'lucide-react';
import {
  generateGitLabCiYaml,
  generateReviewAgentTs,
  generateWebhookServerTs,
  type AgentTemplateOptions,
} from '../data/agentTemplates';
import type { ReviewDepth, ReviewFocus, ReviewSeverity } from '../types/review';

type CodeTab = 'agent' | 'ci' | 'webhook';

export function AgentCodeStudio() {
  const [activeTab, setActiveTab] = useState<CodeTab>('agent');
  const [options, setOptions] = useState<AgentTemplateOptions>({
    focus: 'all',
    depth: 'standard',
    minInlineSeverity: 'major',
    postSummaryNote: true,
    failPipelineOnCritical: true,
  });
  const [copiedTab, setCopiedTab] = useState<CodeTab | null>(null);

  const files = useMemo(
    () => ({
      agent: {
        filename: 'scripts/review-agent.ts',
        downloadName: 'review-agent.ts',
        subtitle: 'Standalone TypeScript agent using @google/genai and GitLab Discussions API v4',
        code: generateReviewAgentTs(options),
      },
      ci: {
        filename: '.gitlab-ci.yml',
        downloadName: '.gitlab-ci.yml',
        subtitle: 'GitLab CI/CD merge request pipeline configuration',
        code: generateGitLabCiYaml(options),
      },
      webhook: {
        filename: 'server/webhook.ts',
        downloadName: 'webhook.ts',
        subtitle: 'Event-driven Express receiver for GitLab Merge Request Hook payloads',
        code: generateWebhookServerTs(options),
      },
    }),
    [options]
  );

  const currentFile = files[activeTab];
  const codeLines = useMemo(() => currentFile.code.split('\n'), [currentFile.code]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(currentFile.code);
      setCopiedTab(activeTab);
      setTimeout(() => setCopiedTab((cur) => (cur === activeTab ? null : cur)), 1800);
    } catch {
      // Clipboard API unavailable
    }
  }

  function handleDownload() {
    const blob = new Blob([currentFile.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = currentFile.downloadName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5 max-w-2xl">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-100">
            GitLab Agent Code & Pipeline Kit
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            Configure your review policy below and export production-ready TypeScript and GitLab
            CI/CD definitions to run automated Merge Request reviews inside your own repository.
          </p>
        </div>
      </div>

      {/* Configuration Controls */}
      <section className="border border-slate-800 bg-[#0F172A] rounded-lg p-5">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-300">Primary Review Focus</span>
            <select
              value={options.focus}
              onChange={(e) =>
                setOptions((prev) => ({ ...prev, focus: e.target.value as ReviewFocus }))
              }
              className="w-full h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
            >
              <option value="all">Comprehensive (All Checks)</option>
              <option value="security">Security & Auth Audit</option>
              <option value="bugs">Logic & Edge-Case Bugs</option>
              <option value="performance">Performance & Queries</option>
              <option value="architecture">Architecture & Maintainability</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-300">Reasoning Depth</span>
            <select
              value={options.depth}
              onChange={(e) =>
                setOptions((prev) => ({ ...prev, depth: e.target.value as ReviewDepth }))
              }
              className="w-full h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
            >
              <option value="standard">Standard (Balanced Latency)</option>
              <option value="deep">Deep (Extended Reasoning)</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-300">Inline Thread Threshold</span>
            <select
              value={options.minInlineSeverity}
              onChange={(e) =>
                setOptions((prev) => ({
                  ...prev,
                  minInlineSeverity: e.target.value as ReviewSeverity,
                }))
              }
              className="w-full h-10 px-3 text-sm bg-[#0B1120] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-[#FC6D26]"
            >
              <option value="critical">Critical only</option>
              <option value="major">Major & Critical</option>
              <option value="minor">Minor, Major & Critical</option>
              <option value="nit">All findings including Nits</option>
            </select>
          </label>

          <div className="flex flex-col justify-center gap-2.5 pt-1">
            <label className="inline-flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={options.postSummaryNote}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, postSummaryNote: e.target.checked }))
                }
                className="h-4 w-4 rounded border-slate-700 bg-[#0B1120] accent-[#FC6D26]"
              />
              Post MR summary note
            </label>
            <label className="inline-flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={options.failPipelineOnCritical}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, failPipelineOnCritical: e.target.checked }))
                }
                className="h-4 w-4 rounded border-slate-700 bg-[#0B1120] accent-[#FC6D26]"
              />
              Block pipeline on critical findings
            </label>
          </div>
        </div>
      </section>

      {/* Code Viewer */}
      <section className="border border-slate-800 bg-[#0F172A] rounded-lg overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-[#131D33] border-b border-slate-800">
          <div className="flex items-center gap-1 p-1 bg-[#0B1120] rounded-md border border-slate-800 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('agent')}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                activeTab === 'agent'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              scripts/review-agent.ts
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ci')}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                activeTab === 'ci'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              .gitlab-ci.yml
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('webhook')}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                activeTab === 'webhook'
                  ? 'bg-[#1E293B] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              server/webhook.ts
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B1120] border border-slate-700 rounded-md hover:border-slate-500 transition-colors whitespace-nowrap shrink-0"
            >
              {copiedTab === activeTab ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedTab === activeTab ? 'Copied' : 'Copy Code'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#E24329] rounded-md hover:bg-[#FC6D26] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Download {currentFile.downloadName}
            </button>
          </div>
        </div>

        <div className="px-4 py-2 border-b border-slate-800 bg-[#0D1526] flex items-center justify-between text-xs text-slate-400">
          <span>{currentFile.subtitle}</span>
          <span className="font-mono tabular-nums">{codeLines.length} lines</span>
        </div>

        <div className="max-h-[540px] overflow-auto bg-[#090E1A]">
          <table className="w-full border-collapse font-mono text-xs leading-5">
            <tbody>
              {codeLines.map((line, i) => (
                <tr key={i} className="hover:bg-slate-900/60">
                  <td className="w-12 select-none px-3 py-0.5 text-right text-slate-600 border-r border-slate-800/70 tabular-nums">
                    {i + 1}
                  </td>
                  <td className="px-4 py-0.5 text-slate-200 whitespace-pre">{line}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Setup Steps */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border border-slate-800 bg-[#0F172A] rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <FileCode2 className="h-4 w-4 text-[#FC6D26] shrink-0" />
            01. Add Agent Files
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Commit <code className="text-slate-200">scripts/review-agent.ts</code> and{' '}
            <code className="text-slate-200">.gitlab-ci.yml</code> to your repository and include{' '}
            <code className="text-slate-200">@google/genai</code> in dependencies.
          </p>
        </div>

        <div className="border border-slate-800 bg-[#0F172A] rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <ShieldCheck className="h-4 w-4 text-[#FC6D26] shrink-0" />
            02. Configure Masked Variables
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            In GitLab <span className="text-slate-200">Settings &gt; CI/CD &gt; Variables</span>,
            add masked variables for <code className="text-slate-200">GEMINI_API_KEY</code> and{' '}
            <code className="text-slate-200">GITLAB_TOKEN</code> (with <code className="text-slate-200">api</code> scope).
          </p>
        </div>

        <div className="border border-slate-800 bg-[#0F172A] rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Terminal className="h-4 w-4 text-[#FC6D26] shrink-0" />
            03. Trigger on Merge Requests
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Every new or updated Merge Request triggers{' '}
            <code className="text-slate-200">ai_code_review</code>, anchoring inline suggestions to
            exact <code className="text-slate-200">diff_refs</code> lines.
          </p>
        </div>
      </section>
    </div>
  );
}
