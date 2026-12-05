import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import {
  fetchGitLabMergeRequest,
  postReviewToGitLab,
} from './server/gitlabClient.ts';
import {
  parseRawUnifiedDiff,
  runAgentCodeReview,
} from './server/reviewEngine.ts';
import type {
  AgentReviewResult,
  MergeRequestContext,
  ReviewDepth,
  ReviewFinding,
  ReviewFocus,
} from './src/types/review.ts';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '3mb' }));

interface StoredReviewEntry {
  review: AgentReviewResult;
  source: MergeRequestContext['source'];
  webUrl?: string;
}

const reviewHistory: StoredReviewEntry[] = [];

function recordReview(entry: StoredReviewEntry) {
  reviewHistory.unshift(entry);
  if (reviewHistory.length > 25) {
    reviewHistory.length = 25;
  }
}

function timingSafeSecretEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

app.get('/api/config/status', (_req: Request, res: Response) => {
  res.json({
    hasServerGitLabToken: Boolean(process.env.GITLAB_TOKEN?.trim()),
    hasWebhookSecret: Boolean(process.env.GITLAB_WEBHOOK_SECRET?.trim()),
    model: 'gemini-4-hydrogen',
  });
});

app.get('/api/reviews', (_req: Request, res: Response) => {
  res.json({ reviews: reviewHistory });
});

app.post('/api/gitlab/mr', async (req: Request, res: Response) => {
  try {
    const { mrUrl, gitlabUrl, projectId, mrIid, token } = req.body as {
      mrUrl?: string;
      gitlabUrl?: string;
      projectId?: string;
      mrIid?: string | number;
      token?: string;
    };

    const mr = await fetchGitLabMergeRequest({
      mrUrl,
      gitlabUrl,
      projectId,
      mrIid,
      token,
    });
    res.json({ mr });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch GitLab Merge Request.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/diff/parse', (req: Request, res: Response) => {
  try {
    const { rawDiff, title, sourceBranch, targetBranch, description } = req.body as {
      rawDiff?: string;
      title?: string;
      sourceBranch?: string;
      targetBranch?: string;
      description?: string;
    };

    if (!rawDiff || typeof rawDiff !== 'string' || !rawDiff.trim()) {
      res.status(400).json({ error: 'Unified diff content is required.' });
      return;
    }

    const files = parseRawUnifiedDiff(rawDiff);
    if (files.length === 0) {
      res.status(400).json({ error: 'Could not parse any file diffs from input.' });
      return;
    }

    const mr: MergeRequestContext = {
      title: title?.trim() || 'Pasted Patch Review',
      description: description?.trim() || '',
      authorName: 'Local Patch',
      sourceBranch: sourceBranch?.trim() || 'feature/patch',
      targetBranch: targetBranch?.trim() || 'main',
      files,
      source: 'paste',
    };

    res.json({ mr });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to parse unified diff.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/review', async (req: Request, res: Response) => {
  try {
    const { mr, focus, depth, customRules } = req.body as {
      mr?: MergeRequestContext;
      focus?: ReviewFocus;
      depth?: ReviewDepth;
      customRules?: string;
    };

    if (!mr || !Array.isArray(mr.files) || mr.files.length === 0) {
      res.status(400).json({ error: 'Merge Request context with at least one file diff is required.' });
      return;
    }

    const validFocus: ReviewFocus[] = ['all', 'security', 'bugs', 'performance', 'architecture'];
    const selectedFocus: ReviewFocus = validFocus.includes(focus as ReviewFocus)
      ? (focus as ReviewFocus)
      : 'all';
    const selectedDepth: ReviewDepth = depth === 'deep' ? 'deep' : 'standard';

    const review = await runAgentCodeReview({
      mr,
      focus: selectedFocus,
      depth: selectedDepth,
      customRules,
    });

    recordReview({
      review,
      source: mr.source,
      webUrl: mr.webUrl,
    });

    res.json({ review });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Code review execution failed.';
    const status = message.includes('GEMINI_API_KEY') ? 500 : 502;
    res.status(status).json({ error: message });
  }
});

app.post('/api/gitlab/post-review', async (req: Request, res: Response) => {
  try {
    const {
      gitlabUrl,
      projectId,
      mrIid,
      token,
      diffRefs,
      review,
      findingsToPost,
      postSummary,
    } = req.body as {
      gitlabUrl?: string;
      projectId?: string;
      mrIid?: number;
      token?: string;
      diffRefs?: MergeRequestContext['diffRefs'];
      review?: AgentReviewResult;
      findingsToPost?: ReviewFinding[];
      postSummary?: boolean;
    };

    if (!gitlabUrl || !projectId || !mrIid || !review) {
      res.status(400).json({ error: 'Missing required GitLab Merge Request identifiers or review payload.' });
      return;
    }

    const outcome = await postReviewToGitLab({
      gitlabUrl,
      projectId,
      mrIid,
      token,
      diffRefs,
      review,
      findingsToPost: Array.isArray(findingsToPost) ? findingsToPost : [],
      postSummary: Boolean(postSummary),
    });

    res.json({ outcome });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to post review comments to GitLab.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/webhook/gitlab', async (req: Request, res: Response) => {
  const configuredSecret = process.env.GITLAB_WEBHOOK_SECRET?.trim();
  if (!configuredSecret) {
    res.status(503).json({
      error: 'GITLAB_WEBHOOK_SECRET is not configured on this server.',
    });
    return;
  }

  const headerToken = req.header('X-Gitlab-Token') || '';
  if (!headerToken || !timingSafeSecretEquals(headerToken, configuredSecret)) {
    res.status(401).json({ error: 'Invalid webhook token.' });
    return;
  }

  const event = req.header('X-Gitlab-Event') || '';
  const payload = req.body as {
    object_kind?: string;
    project?: { id?: number; path_with_namespace?: string; web_url?: string };
    object_attributes?: { iid?: number; action?: string; url?: string };
  };

  if (payload?.object_kind !== 'merge_request') {
    res.status(202).json({ ignored: true, reason: `Unsupported event: ${event || payload?.object_kind}` });
    return;
  }

  const action = payload.object_attributes?.action;
  if (!action || !['open', 'reopen', 'update'].includes(action)) {
    res.status(202).json({ ignored: true, reason: `Ignored MR action: ${action || 'unknown'}` });
    return;
  }

  const mrIid = payload.object_attributes?.iid;
  const projectPath = payload.project?.path_with_namespace || String(payload.project?.id || '');
  const webUrl = payload.project?.web_url;

  if (!mrIid || !projectPath || !webUrl) {
    res.status(400).json({ error: 'Malformed GitLab Merge Request webhook payload.' });
    return;
  }

  let baseOrigin = 'https://gitlab.com';
  try {
    baseOrigin = new URL(webUrl).origin;
  } catch {
    res.status(400).json({ error: 'Invalid project web_url in webhook payload.' });
    return;
  }

  res.status(202).json({
    accepted: true,
    project: projectPath,
    mrIid,
    action,
  });

  // Run asynchronous review in the background and optionally post back when GITLAB_TOKEN is configured
  void (async () => {
    try {
      const mr = await fetchGitLabMergeRequest({
        gitlabUrl: baseOrigin,
        projectId: projectPath,
        mrIid,
      });
      const review = await runAgentCodeReview({
        mr,
        focus: 'all',
        depth: 'standard',
      });
      recordReview({ review, source: 'gitlab', webUrl: mr.webUrl });
      if (process.env.GITLAB_TOKEN?.trim()) {
        await postReviewToGitLab({
          gitlabUrl: baseOrigin,
          projectId: projectPath,
          mrIid,
          diffRefs: mr.diffRefs,
          review,
          findingsToPost: review.findings.filter((f) => f.severity === 'critical' || f.severity === 'major'),
          postSummary: true,
        });
      }
    } catch (err) {
      console.error('Webhook background review failed:', err instanceof Error ? err.message : err);
    }
  })();
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MergeLens server listening on http://localhost:${PORT}`);
  });
}

startServer();
