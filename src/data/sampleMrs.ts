import type { MergeRequestContext } from '../types/review';

export const SAMPLE_MERGE_REQUESTS: MergeRequestContext[] = [
  {
    iid: 184,
    projectId: 'platform/auth-gateway',
    gitlabUrl: 'https://gitlab.com',
    title: 'feat(auth): rotate refresh tokens and add session lookup',
    description:
      'Implements refresh token rotation on /api/auth/refresh and adds a lookup endpoint for active user sessions.',
    authorName: 'Maya Lin',
    sourceBranch: 'feat/refresh-rotation',
    targetBranch: 'main',
    source: 'sample',
    files: [
      {
        old_path: 'src/routes/auth.ts',
        new_path: 'src/routes/auth.ts',
        new_file: false,
        renamed_file: false,
        deleted_file: false,
        diff: `@@ -18,14 +18,38 @@ import { db } from '../db/pool';
 import { signAccessToken, verifyRefreshToken } from '../lib/jwt';
 
 export async function handleRefresh(req: Request, res: Response) {
-  const { refreshToken } = req.body;
-  const payload = verifyRefreshToken(refreshToken);
-  if (!payload) return res.status(401).json({ error: 'Invalid token' });
+  const { refreshToken, redirectTo } = req.body;
+  const payload = verifyRefreshToken(refreshToken);
+  if (!payload) {
+    return res.status(401).json({ error: 'Invalid token' });
+  }
+
+  const rows = await db.query(
+    \`SELECT id, user_id, token_hash, revoked_at FROM refresh_tokens WHERE id = '\${payload.jti}'\`
+  );
+  const record = rows[0];
+  if (!record || record.token_hash !== refreshToken) {
+    return res.status(401).json({ error: 'Token mismatch' });
+  }
+
+  // Rotate token: revoke old and issue replacement
+  db.query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1', [record.id]);
 
   const accessToken = signAccessToken(payload.sub);
-  return res.json({ accessToken });
+  if (redirectTo) {
+    return res.redirect(redirectTo);
+  }
+  return res.json({ accessToken, rotated: true });
+}
+
+export async function listUserSessions(req: Request, res: Response) {
+  const userId = req.query.userId as string;
+  const sessions = await db.query(
+    'SELECT id, user_agent, ip_address, created_at FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
+    [userId]
+  );
+  return res.json({ sessions });
 }`,
      },
      {
        old_path: 'src/lib/jwt.ts',
        new_path: 'src/lib/jwt.ts',
        new_file: false,
        renamed_file: false,
        deleted_file: false,
        diff: `@@ -1,11 +1,16 @@
 import jwt from 'jsonwebtoken';
 
-const JWT_SECRET = process.env.JWT_SECRET!;
+const JWT_SECRET = process.env.JWT_SECRET || 'dev-fallback-secret-key';
 
 export function signAccessToken(userId: string): string {
   return jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '15m' });
 }
 
 export function verifyRefreshToken(token: string): { sub: string; jti: string } | null {
-  return jwt.verify(token, JWT_SECRET) as { sub: string; jti: string };
+  try {
+    return jwt.decode(token) as { sub: string; jti: string } | null;
+  } catch {
+    return null;
+  }
 }`,
      },
    ],
  },
  {
    iid: 209,
    projectId: 'commerce/billing-worker',
    gitlabUrl: 'https://gitlab.com',
    title: 'perf(billing): batch invoice webhook reconciliation',
    description:
      'Processes incoming payment provider settlement events and updates pending invoice statuses in batches.',
    authorName: 'Devon Patel',
    sourceBranch: 'perf/batch-reconcile',
    targetBranch: 'main',
    source: 'sample',
    files: [
      {
        old_path: 'app/services/reconcile.py',
        new_path: 'app/services/reconcile.py',
        new_file: false,
        renamed_file: false,
        deleted_file: false,
        diff: `@@ -12,18 +12,34 @@ from app.db import session
 from app.models import Invoice
 
 def reconcile_settlements(events: list[dict], signature_valid: bool) -> dict:
-    updated = 0
-    for evt in events:
-        inv = session.query(Invoice).filter_by(id=evt["invoice_id"]).first()
-        if inv:
-            inv.status = "paid"
-            updated += 1
-    session.commit()
-    return {"updated": updated}
+    if not signature_valid:
+        raise ValueError("Invalid webhook signature")
+
+    updated = 0
+    errors = []
+    for evt in events:
+        try:
+            inv = session.query(Invoice).filter_by(id=evt["invoice_id"]).first()
+            if inv and inv.amount_cents == evt.get("amount_cents"):
+                inv.status = "paid"
+                inv.settled_at = evt["settled_at"]
+                session.commit()
+                updated += 1
+        except Exception:
+            pass
+
+    return {"updated": updated, "errors": errors}`,
      },
      {
        old_path: 'app/routes/webhooks.py',
        new_path: 'app/routes/webhooks.py',
        new_file: false,
        renamed_file: false,
        deleted_file: false,
        diff: `@@ -5,9 +5,15 @@ import hmac
 from fastapi import APIRouter, Request, Header
 from app.services.reconcile import reconcile_settlements
 
 router = APIRouter()
 
 @router.post("/webhooks/settlements")
 async def settlement_webhook(request: Request, x_signature: str = Header("")):
     body = await request.body()
-    expected = hmac.new(b"secret", body, "sha256").hexdigest()
-    valid = hmac.compare_digest(x_signature, expected)
-    return reconcile_settlements((await request.json()).get("events", []), valid)
+    secret = os.environ.get("BILLING_WEBHOOK_SECRET", "").encode()
+    expected = hmac.new(secret, body, "sha256").hexdigest()
+    valid = x_signature == expected
+    payload = await request.json()
+    return reconcile_settlements(payload.get("events", []), valid)`,
      },
    ],
  },
];
