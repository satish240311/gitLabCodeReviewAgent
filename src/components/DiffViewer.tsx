import { useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Info,
  MessageSquare,
} from 'lucide-react';
import type { GitLabFileDiff, ReviewFinding, ReviewSeverity } from '../types/review';

interface DiffViewerProps {
  files: GitLabFileDiff[];
  findings: ReviewFinding[];
  selectedFindingIds: Set<string>;
  onToggleSelectFinding: (id: string) => void;
  activeFileFilter: string | null;
  canSelectForGitLab: boolean;
}

interface ParsedDiffLine {
  type: 'hunk' | 'add' | 'del' | 'context' | 'meta';
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

function parseUnifiedDiffLines(diff: string): ParsedDiffLine[] {
  const rawLines = diff.split('\n');
  const parsed: ParsedDiffLine[] = [];
  let oldCursor = 0;
  let newCursor = 0;

  for (const line of rawLines) {
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldCursor = Number(hunkMatch[1]);
      newCursor = Number(hunkMatch[2]);
      parsed.push({ type: 'hunk', oldLine: null, newLine: null, content: line });
      continue;
    }

    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
      parsed.push({ type: 'meta', oldLine: null, newLine: null, content: line });
      continue;
    }

    if (line.startsWith('+')) {
      parsed.push({
        type: 'add',
        oldLine: null,
        newLine: newCursor,
        content: line.slice(1),
      });
      newCursor += 1;
    } else if (line.startsWith('-')) {
      parsed.push({
        type: 'del',
        oldLine: oldCursor,
        newLine: null,
        content: line.slice(1),
      });
      oldCursor += 1;
    } else if (line.startsWith('\\')) {
      parsed.push({ type: 'meta', oldLine: null, newLine: null, content: line });
    } else {
      parsed.push({
        type: 'context',
        oldLine: oldCursor,
        newLine: newCursor,
        content: line.startsWith(' ') ? line.slice(1) : line,
      });
      oldCursor += 1;
      newCursor += 1;
    }
  }

  return parsed;
}

function countDiffChanges(lines: ParsedDiffLine[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of lines) {
    if (l.type === 'add') additions += 1;
    if (l.type === 'del') deletions += 1;
  }
  return { additions, deletions };
}

function SeverityLabel({ severity }: { severity: ReviewSeverity }) {
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-400">
        <AlertOctagon className="h-3.5 w-3.5 shrink-0" />
        Critical
      </span>
    );
  }
  if (severity === 'major') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        Major
      </span>
    );
  }
  if (severity === 'minor') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-400">
        <Info className="h-3.5 w-3.5 shrink-0" />
        Minor
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
      Nit
    </span>
  );
}

export function DiffViewer({
  files,
  findings,
  selectedFindingIds,
  onToggleSelectFinding,
  activeFileFilter,
  canSelectForGitLab,
}: DiffViewerProps) {
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set());
  const [copiedPatchId, setCopiedPatchId] = useState<string | null>(null);

  const visibleFiles = useMemo(() => {
    if (!activeFileFilter) return files;
    return files.filter((f) => f.new_path === activeFileFilter || f.old_path === activeFileFilter);
  }, [files, activeFileFilter]);

  const findingsByFile = useMemo(() => {
    const map = new Map<string, ReviewFinding[]>();
    for (const f of findings) {
      const list = map.get(f.file) || [];
      list.push(f);
      map.set(f.file, list);
    }
    return map;
  }, [findings]);

  function toggleCollapse(path: string) {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  async function handleCopyPatch(id: string, patch: string) {
    try {
      await navigator.clipboard.writeText(patch);
      setCopiedPatchId(id);
      setTimeout(() => setCopiedPatchId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // Clipboard blocked in restricted context
    }
  }

  if (visibleFiles.length === 0) {
    return (
      <div className="border border-slate-800 bg-[#0F172A] rounded-lg p-8 text-center">
        <p className="text-sm text-slate-400">No file diffs match the current filter.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {visibleFiles.map((file) => {
        const isCollapsed = collapsedFiles.has(file.new_path);
        const parsedLines = parseUnifiedDiffLines(file.diff || '');
        const { additions, deletions } = countDiffChanges(parsedLines);
        const fileFindings = findingsByFile.get(file.new_path) || [];

        const findingsByLine = new Map<number, ReviewFinding[]>();
        const unanchoredFindings: ReviewFinding[] = [];
        const presentNewLines = new Set(
          parsedLines.map((l) => l.newLine).filter((n): n is number => n !== null)
        );

        for (const f of fileFindings) {
          if (presentNewLines.has(f.line)) {
            const list = findingsByLine.get(f.line) || [];
            list.push(f);
            findingsByLine.set(f.line, list);
          } else {
            unanchoredFindings.push(f);
          }
        }

        const statusText = file.new_file
          ? 'Added'
          : file.deleted_file
            ? 'Deleted'
            : file.renamed_file
              ? 'Renamed'
              : 'Modified';

        return (
          <section
            key={file.new_path}
            className="border border-slate-800 bg-[#0F172A] rounded-lg overflow-hidden"
          >
            <button
              type="button"
              onClick={() => toggleCollapse(file.new_path)}
              className="w-full flex items-center justify-between gap-4 px-4 py-2.5 bg-[#131D33] border-b border-slate-800 text-left hover:bg-[#17233D] transition-colors"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {isCollapsed ? (
                  <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                )}
                <FileCode2 className="h-4 w-4 text-slate-400 shrink-0" />
                <span className="font-mono text-xs sm:text-sm text-slate-100 truncate">
                  {file.new_path}
                </span>
              </div>

              <div className="flex items-center gap-3 text-xs text-slate-400 shrink-0 tabular-nums font-mono">
                <span className="font-sans text-slate-400">{statusText}</span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-400">+{additions}</span>
                <span className="text-rose-400">-{deletions}</span>
                {fileFindings.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-sans font-medium text-[#FC6D26]">
                      {fileFindings.length} {fileFindings.length === 1 ? 'finding' : 'findings'}
                    </span>
                  </>
                )}
              </div>
            </button>

            {!isCollapsed && (
              <div className="overflow-x-auto">
                {unanchoredFindings.length > 0 && (
                  <div className="border-b border-slate-800 bg-[#11192C] p-3 space-y-2.5">
                    {unanchoredFindings.map((finding) => (
                      <InlineFindingBlock
                        key={finding.id}
                        finding={finding}
                        selected={selectedFindingIds.has(finding.id)}
                        canSelect={canSelectForGitLab}
                        onToggleSelect={() => onToggleSelectFinding(finding.id)}
                        copied={copiedPatchId === finding.id}
                        onCopyPatch={() =>
                          finding.patch && handleCopyPatch(finding.id, finding.patch)
                        }
                      />
                    ))}
                  </div>
                )}

                <table className="w-full border-collapse font-mono text-xs leading-5">
                  <tbody>
                    {parsedLines.map((line, idx) => {
                      const lineFindings =
                        line.newLine !== null ? findingsByLine.get(line.newLine) || [] : [];

                      const rowBg =
                        line.type === 'hunk'
                          ? 'bg-[#16213A] text-sky-300/90'
                          : line.type === 'add'
                            ? 'bg-emerald-950/35 text-emerald-100'
                            : line.type === 'del'
                              ? 'bg-rose-950/35 text-rose-100'
                              : line.type === 'meta'
                                ? 'bg-[#0D1526] text-slate-500'
                                : 'text-slate-300';

                      const gutterBg =
                        line.type === 'add'
                          ? 'bg-emerald-950/50 text-emerald-400/80'
                          : line.type === 'del'
                            ? 'bg-rose-950/50 text-rose-400/80'
                            : 'text-slate-600';

                      const prefix =
                        line.type === 'add'
                          ? '+'
                          : line.type === 'del'
                            ? '-'
                            : line.type === 'hunk' || line.type === 'meta'
                              ? ''
                              : ' ';

                      return (
                        <FragmentRow
                          key={`${file.new_path}-${idx}`}
                          line={line}
                          rowBg={rowBg}
                          gutterBg={gutterBg}
                          prefix={prefix}
                          lineFindings={lineFindings}
                          selectedFindingIds={selectedFindingIds}
                          canSelectForGitLab={canSelectForGitLab}
                          onToggleSelectFinding={onToggleSelectFinding}
                          copiedPatchId={copiedPatchId}
                          onCopyPatch={handleCopyPatch}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

interface FragmentRowProps {
  line: ParsedDiffLine;
  rowBg: string;
  gutterBg: string;
  prefix: string;
  lineFindings: ReviewFinding[];
  selectedFindingIds: Set<string>;
  canSelectForGitLab: boolean;
  onToggleSelectFinding: (id: string) => void;
  copiedPatchId: string | null;
  onCopyPatch: (id: string, patch: string) => void;
}

function FragmentRow({
  line,
  rowBg,
  gutterBg,
  prefix,
  lineFindings,
  selectedFindingIds,
  canSelectForGitLab,
  onToggleSelectFinding,
  copiedPatchId,
  onCopyPatch,
}: FragmentRowProps) {
  return (
    <>
      <tr className={`${rowBg} hover:bg-slate-800/35 transition-colors`}>
        <td
          className={`w-11 select-none px-2 py-0.5 text-right tabular-nums border-r border-slate-800/70 ${gutterBg}`}
        >
          {line.oldLine ?? ''}
        </td>
        <td
          className={`w-11 select-none px-2 py-0.5 text-right tabular-nums border-r border-slate-800/70 ${gutterBg}`}
        >
          {line.newLine ?? ''}
        </td>
        <td className="px-3 py-0.5 whitespace-pre">
          {prefix && (
            <span className="inline-block w-4 select-none opacity-75">{prefix}</span>
          )}
          <span>{line.content}</span>
        </td>
      </tr>
      {lineFindings.length > 0 && (
        <tr>
          <td colSpan={3} className="bg-[#0B1120] px-4 py-3 border-y border-slate-800">
            <div className="space-y-2.5 max-w-4xl">
              {lineFindings.map((finding) => (
                <InlineFindingBlock
                  key={finding.id}
                  finding={finding}
                  selected={selectedFindingIds.has(finding.id)}
                  canSelect={canSelectForGitLab}
                  onToggleSelect={() => onToggleSelectFinding(finding.id)}
                  copied={copiedPatchId === finding.id}
                  onCopyPatch={() =>
                    finding.patch && onCopyPatch(finding.id, finding.patch)
                  }
                />
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function InlineFindingBlock({
  finding,
  selected,
  canSelect,
  onToggleSelect,
  copied,
  onCopyPatch,
}: {
  finding: ReviewFinding;
  selected: boolean;
  canSelect: boolean;
  onToggleSelect: () => void;
  copied: boolean;
  onCopyPatch: () => void;
}) {
  return (
    <div className="border border-slate-800 bg-[#131D33] rounded-md p-3.5 font-sans">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <SeverityLabel severity={finding.severity} />
            <span aria-hidden="true">·</span>
            <span className="capitalize">{finding.category}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Line {finding.line}</span>
          </div>
          <h4 className="text-sm font-semibold text-slate-100">{finding.title}</h4>
        </div>

        {canSelect && (
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer shrink-0 select-none">
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              className="h-4 w-4 rounded border-slate-700 bg-slate-900 accent-[#FC6D26]"
            />
            Post thread
          </label>
        )}
      </div>

      <p className="mt-2 text-xs sm:text-sm text-slate-300 leading-relaxed">
        {finding.explanation}
      </p>
      <p className="mt-2 text-xs sm:text-sm text-slate-200 leading-relaxed">
        <span className="font-medium text-slate-400">Recommendation: </span>
        {finding.suggestion}
      </p>

      {finding.patch && finding.patch.trim().length > 0 && (
        <div className="mt-3 border border-slate-800 bg-[#0B1120] rounded overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800 bg-[#0F172A]">
            <span className="text-xs text-slate-400">Suggested replacement</span>
            <button
              type="button"
              onClick={onCopyPatch}
              className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy snippet'}
            </button>
          </div>
          <pre className="p-3 text-xs font-mono text-emerald-300 overflow-x-auto">
            <code>{finding.patch}</code>
          </pre>
        </div>
      )}
    </div>
  );
}
