'use strict';
/**
 * GitHub integration: connect an account, browse repositories and pull
 * requests, run the automated Terraform review on a PR, and open a PR that
 * carries a project's generated HCL.
 *
 *   GET    /api/github/connection
 *   PUT    /api/github/connection                 { token }
 *   DELETE /api/github/connection
 *   GET    /api/github/repos?page&per_page
 *   GET    /api/github/repos/:owner/:repo/pulls?state
 *   POST   /api/github/repos/:owner/:repo/pulls/:number/review
 *          { post?: boolean }   — dry run unless post === true
 *   POST   /api/github/projects/:id/push
 *          { repoUrl|projectUrl|repositoryUrl|owner/repo, branch, path?, baseBranch? }
 *   POST   /api/github/projects/:id/pull-request
 *          { repoUrl|projectUrl|repositoryUrl|owner/repo, branch, path?, baseBranch?, title? }
 */
const router = require('express').Router();
const crypto = require('crypto');
const { authMiddleware } = require('../middleware/auth');
const { audit, attachAuditResponseHook } = require('../middleware/audit');
const { authoriseProject } = require('../utils/projectAccess');
const db = require('../db/connection');
const gh = require('../services/githubClient');
const store = require('../services/githubStore');
const {
  githubRequestDuration,
  githubRequestsTotal,
  githubWritesTotal,
  githubOrphanedWritesTotal,
  githubRateLimitTotal,
} = require('../observability/metrics');
const {
  reviewFiles,
  applyAutofixes,
  buildPullRequestReview,
  toMarkdownReport,
} = require('../services/codeReview');

const { GitHubError } = gh;
const MAX_REVIEW_DIRS = 20;
const MAX_REVIEW_FILES = 150;
const MAX_FILE_BYTES = 512 * 1024;
const GITHUB_PROJECT_WRITE_ROLES = ['editor', 'deployer', 'admin'];
const MAX_MANIFEST_FILES = 20;
const MAX_MANIFEST_FILE_BYTES = 512 * 1024;
const MAX_MANIFEST_TOTAL_BYTES = 2 * 1024 * 1024;

router.use(attachAuditResponseHook);

router.use((req, res, next) => {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const operation = req.route?.path || req.path || 'unknown';
    const status = String(res.statusCode);
    githubRequestDuration.observe(
      { operation, status },
      Number(process.hrtime.bigint() - started) / 1e9
    );
    githubRequestsTotal.inc({ operation, status });
  });
  next();
});

function sendError(req, res, err) {
  if (err instanceof GitHubError && err.status === 429) {
    githubRateLimitTotal.inc({ operation: req.path || 'unknown' });
  }
  if (req.path?.includes('/push') || req.path?.includes('/pull-request') || req.path?.includes('/review')) {
    const operation = req.path.includes('/push') ? 'push' : req.path.includes('/pull-request') ? 'pull_request' : 'pull_request_review';
    githubWritesTotal.inc({ operation, status: 'failed' });
  }
  if (err instanceof GitHubError) {
    const body = { error: err.message, correlationId: req.correlationId };
    if (err.resetAt) body.resetAt = err.resetAt;
    return res.status(err.status).json(body);
  }
  if (err && err.message && err.message.startsWith('[FATAL]')) {
    return res.status(500).json({ error: 'Server encryption is not configured.', correlationId: req.correlationId });
  }
  console.error('[github] unexpected error:', err && err.message, req.correlationId);
  return res.status(500).json({ error: 'Unexpected error talking to GitHub.', correlationId: req.correlationId });
}

function resolveRepository(body) {
  const repositoryUrl = body?.repoUrl || body?.repositoryUrl || body?.projectUrl;
  if (repositoryUrl) return gh.parseRepositoryUrl(repositoryUrl);
  return gh.validateOwnerRepo(body?.owner, body?.repo);
}

function normalizeHcl(hcl) {
  return String(hcl || '').replace(/\r\n/g, '\n').trim();
}

function hclHash(hcl) {
  return crypto.createHash('sha256').update(normalizeHcl(hcl), 'utf8').digest('hex');
}

async function requireSavedHcl(req, res, project) {
  const submitted = req.body?.hcl;
  const submittedHash = typeof req.body?.hclSha256 === 'string' ? req.body.hclSha256.trim().toLowerCase() : null;
  let savedHcl = normalizeHcl(project.last_hcl);
  if (!savedHcl) {
    try {
      const { rows } = await db.query('SELECT last_hcl FROM projects WHERE id = $1', [project.id]);
      savedHcl = normalizeHcl(rows[0]?.last_hcl);
    } catch (_) {
      savedHcl = '';
    }
  }
  const hcl = normalizeHcl(submitted !== undefined ? submitted : savedHcl);
  if (!hcl) {
    res.status(409).json({
      error: 'This project has no generated HCL yet. Save it in the Builder first.',
      code: 'HCL_NOT_SAVED',
    });
    return null;
  }

  const actualHash = hclHash(hcl);
  if (submittedHash && (!/^[a-f0-9]{64}$/.test(submittedHash) || submittedHash !== actualHash)) {
    res.status(409).json({
      error: 'The HCL was changed after it was saved. Save the project, then retry GitHub.',
      code: 'HCL_NOT_SAVED',
    });
    return null;
  }

  if (!savedHcl) {
    res.status(409).json({
      error: 'This project has no saved HCL revision. Save it in the Builder first.',
      code: 'HCL_NOT_SAVED',
    });
    return null;
  }
  if (hclHash(hcl) !== hclHash(savedHcl)) {
    res.status(409).json({
      error: 'The HCL was changed after it was saved. Save the project, then retry GitHub.',
      code: 'HCL_NOT_SAVED',
    });
    return null;
  }
  return hcl;
}

function normalizeManifest(files, hcl, preferredPath) {
  if (files === undefined || files === null) {
    const path = typeof preferredPath === 'string' && preferredPath.trim() ? preferredPath.trim() : 'main.tf';
    gh.validateManifestFilePath(path);
    return { [path]: hcl };
  }
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    const err = new gh.GitHubError(400, 'files must be an object mapping safe repository paths to file contents.');
    throw err;
  }

  const entries = Object.entries(files);
  if (entries.length === 0) {
    const path = typeof preferredPath === 'string' && preferredPath.trim() ? preferredPath.trim() : 'main.tf';
    gh.validateManifestFilePath(path);
    return { [path]: hcl };
  }
  if (entries.length > MAX_MANIFEST_FILES) {
    throw new gh.GitHubError(400, `A GitHub manifest cannot contain more than ${MAX_MANIFEST_FILES} files.`);
  }

  let totalBytes = 0;
  const manifest = {};
  for (const [filePath, content] of entries) {
    gh.validateManifestFilePath(filePath);
    if (typeof content !== 'string') {
      throw new gh.GitHubError(400, `Manifest file "${filePath}" must contain text.`);
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_MANIFEST_FILE_BYTES) {
      throw new gh.GitHubError(413, `Manifest file "${filePath}" is larger than 512 KB.`);
    }
    totalBytes += bytes;
    if (totalBytes > MAX_MANIFEST_TOTAL_BYTES) {
      throw new gh.GitHubError(413, 'The GitHub manifest is larger than 2 MB.');
    }
    manifest[filePath] = content;
  }
  if (!Object.prototype.hasOwnProperty.call(manifest, 'main.tf')) {
    manifest['main.tf'] = hcl;
  }
  return manifest;
}

async function requireConnection(req, res, projectId) {
  let conn = null;
  if (projectId) conn = await store.getProjectConnection(projectId);
  if (!conn) conn = await store.getConnection(req.user.id);
  if (!conn) {
    res.status(409).json({
      error: 'GitHub is not connected. Save a personal access token with PUT /api/github/connection first.',
      code: 'GITHUB_NOT_CONNECTED',
    });
    return null;
  }
  return conn;
}

const isTerraformPath = (p) => /\.(tf|tfvars)$/.test(p);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');

/**
 * Loads every Terraform file in the directories touched by the PR, at the PR
 * head commit. Reviewing only the changed files would make cross-file checks
 * (variables declared in variables.tf, companion resources) report false errors.
 */
async function loadModuleFiles(token, owner, repo, dirs, ref) {
  const out = [];
  for (const dir of dirs.slice(0, MAX_REVIEW_DIRS)) {
    const entries = await gh.listDirectory(token, owner, repo, dir, ref);
    const tf = entries.filter((e) => e.type === 'file' && isTerraformPath(e.name) && e.size <= MAX_FILE_BYTES);
    for (const e of tf) {
      if (out.length >= MAX_REVIEW_FILES) return out;
      out.push({ path: e.path, content: await gh.getFileText(token, owner, repo, e.path, ref) });
    }
  }
  return out;
}

// ─── connection ───────────────────────────────────────────────────────────────

router.get('/connection', authMiddleware, async (req, res) => {
  try {
    const meta = await store.getConnectionMeta(req.user.id);
    if (!meta) return res.json({ connected: false });
    return res.json({ connected: true, login: meta.login, scopes: meta.scopes, connectedAt: meta.connectedAt });
  } catch (err) {
    return sendError(req, res, err);
  }
});

router.put('/connection', authMiddleware, audit('github.connection.save'), async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (token.length < 20 || token.length > 255 || /\s/.test(token)) {
    return res.status(400).json({ error: 'Provide a GitHub personal access token (a single string without spaces).' });
  }
  try {
    const viewer = await gh.getViewer(token);
    await store.saveConnection(req.user.id, token, viewer);
    return res.json({ connected: true, login: viewer.login, scopes: viewer.scopes });
  } catch (err) {
    return sendError(req, res, err);
  }
});

router.delete('/connection', authMiddleware, audit('github.connection.delete'), async (req, res) => {
  try {
    const removed = await store.deleteConnection(req.user.id);
    return res.json({ connected: false, removed });
  } catch (err) {
    return sendError(req, res, err);
  }
});

// ─── project connection (owner/system admin managed) ───────────────────────

router.get('/projects/:id/connection', authMiddleware, async (req, res) => {
  const project = await authoriseProject(req, res, ['viewer', 'editor', 'deployer', 'admin']);
  if (!project) return;
  try {
    const projectMeta = await store.getProjectConnectionMeta(project.id);
    if (projectMeta) return res.json({ connected: true, scope: 'project', ...projectMeta });
    const personalMeta = await store.getConnectionMeta(req.user.id);
    return res.json(personalMeta
      ? { connected: true, scope: 'personal', login: personalMeta.login, scopes: personalMeta.scopes, connectedAt: personalMeta.connectedAt }
      : { connected: false, scope: 'none' });
  } catch (err) {
    return sendError(req, res, err);
  }
});

router.put('/projects/:id/connection', authMiddleware, audit('github.project_connection.save'), async (req, res) => {
  const project = await authoriseProject(req, res, ['viewer', 'editor', 'deployer', 'admin']);
  if (!project) return;
  if (project.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only the project owner or a system admin can manage the project GitHub connection.' });
  }
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (token.length < 20 || token.length > 255 || /\s/.test(token)) {
    return res.status(400).json({ error: 'Provide a GitHub personal access token (a single string without spaces).' });
  }
  try {
    const viewer = await gh.getViewer(token);
    await store.saveProjectConnection(project.id, req.user.id, token, viewer);
    return res.json({ connected: true, scope: 'project', login: viewer.login, scopes: viewer.scopes });
  } catch (err) {
    return sendError(req, res, err);
  }
});

router.delete('/projects/:id/connection', authMiddleware, audit('github.project_connection.delete'), async (req, res) => {
  const project = await authoriseProject(req, res, ['viewer', 'editor', 'deployer', 'admin']);
  if (!project) return;
  if (project.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only the project owner or a system admin can manage the project GitHub connection.' });
  }
  try {
    const removed = await store.deleteProjectConnection(project.id);
    return res.json({ connected: false, scope: 'none', removed });
  } catch (err) {
    return sendError(req, res, err);
  }
});

// ─── browsing ─────────────────────────────────────────────────────────────────

router.get('/repos', authMiddleware, async (req, res) => {
  try {
    const conn = await requireConnection(req, res);
    if (!conn) return;
    const repos = await gh.listRepos(conn.token, { page: req.query.page, perPage: req.query.per_page });
    return res.json({ repos });
  } catch (err) {
    return sendError(req, res, err);
  }
});

router.get('/repos/:owner/:repo/pulls', authMiddleware, async (req, res) => {
  try {
    const conn = await requireConnection(req, res);
    if (!conn) return;
    const pulls = await gh.listPullRequests(conn.token, req.params.owner, req.params.repo, { state: req.query.state });
    return res.json({ pulls });
  } catch (err) {
    return sendError(req, res, err);
  }
});

// ─── review ───────────────────────────────────────────────────────────────────

router.post('/repos/:owner/:repo/pulls/:number/review', authMiddleware,
  audit('github.pull_request.review'), async (req, res) => {
    try {
      const { owner, repo } = gh.validateOwnerRepo(req.params.owner, req.params.repo);
      const number = Number(req.params.number);
      const post = req.body?.post === true;
      let projectId = null;

      if (post) {
        projectId = req.body?.projectId;
        if (!projectId) {
          return res.status(400).json({
            error: 'projectId is required when posting a pull request review.',
            code: 'PROJECT_ID_REQUIRED',
          });
        }
        req.params.id = projectId;
        const project = await authoriseProject(req, res, GITHUB_PROJECT_WRITE_ROLES);
        if (!project) return;
      }
      const conn = await requireConnection(req, res, projectId);
      if (!conn) return;

      const pr = await gh.getPullRequest(conn.token, owner, repo, number);
      const changed = (await gh.listPullRequestFiles(conn.token, owner, repo, number))
        .filter((f) => f.status !== 'removed' && isTerraformPath(f.path));

      if (changed.length === 0) {
        return res.json({ dryRun: !post, pr, verdict: 'approve', message: 'No Terraform files changed in this pull request.' });
      }

      const dirs = [...new Set(changed.map((f) => dirOf(f.path)))];
      const files = await loadModuleFiles(conn.token, owner, repo, dirs, pr.headSha);
      const report = reviewFiles(files, { changedPaths: changed.map((f) => f.path) });
      const patches = new Map(changed.map((f) => [f.path, f.patch]));
      const review = buildPullRequestReview(report, patches, { title: `Automated Terraform review · #${number}` });

      if (!post) {
        return res.json({
          dryRun: true, pr, report, review,
          markdown: toMarkdownReport(report, { title: `Terraform review for #${number}` }),
        });
      }
      const posted = await gh.createPullRequestReview(conn.token, owner, repo, number, {
        event: review.event, body: review.body, comments: review.comments, commitId: pr.headSha,
      });
      githubWritesTotal.inc({ operation: 'pull_request_review', status: 'succeeded' });
      return res.json({ dryRun: false, pr, report, posted });
    } catch (err) {
      return sendError(req, res, err);
    }
  });

// ─── project push and pull request ──────────────────────────────────────────

router.post('/projects/:id/push', authMiddleware, audit('github.push'), async (req, res) => {
  const project = await authoriseProject(req, res, GITHUB_PROJECT_WRITE_ROLES);
  if (!project) return; // authoriseProject has already written the 403/404
  try {
    const conn = await requireConnection(req, res, project.id);
    if (!conn) return;
    const hcl = await requireSavedHcl(req, res, project);
    if (!hcl) return;
    const { owner, repo } = resolveRepository(req.body);
    const branch = gh.validateBranch(req.body?.branch);
    const manifest = normalizeManifest(req.body?.files, hcl, req.body?.path);

    let branchSha = await gh.getBranchSha(conn.token, owner, repo, branch);
    let createdBranch = false;
    if (!branchSha) {
      const repoInfo = await gh.getRepo(conn.token, owner, repo);
      const base = gh.validateBranch(req.body?.baseBranch || repoInfo.defaultBranch);
      const baseSha = await gh.getBranchSha(conn.token, owner, repo, base);
      if (!baseSha) return res.status(404).json({ error: `Base branch "${base}" was not found.` });
      await gh.createBranch(conn.token, owner, repo, branch, baseSha);
      createdBranch = true;
    }

    const manifestFiles = Object.entries(manifest).map(([path, content]) => ({ path, content }));
    const report = reviewFiles(manifestFiles);
    let commit;
    try {
      commit = await gh.putManifestFiles(conn.token, owner, repo, {
        branch,
        files: manifestFiles,
        message: `Update Terraform files from TFGen project "${project.name}"`,
      });
    } catch (err) {
      if (createdBranch) {
        try {
          await gh.deleteBranch(conn.token, owner, repo, branch);
        } catch (_) {
          githubOrphanedWritesTotal.inc({ operation: 'push' });
        }
      }
      throw err;
    }
    githubWritesTotal.inc({ operation: 'push', status: 'succeeded' });
    return res.status(201).json({ commit, branch, files: Object.keys(manifest), verdict: report.verdict, counts: report.counts });
  } catch (err) {
    return sendError(req, res, err);
  }
});

router.post('/projects/:id/pull-request', authMiddleware, audit('github.pull_request.create'), async (req, res) => {
  const project = await authoriseProject(req, res, GITHUB_PROJECT_WRITE_ROLES);
  if (!project) return; // authoriseProject has already written the 403/404
  try {
    const conn = await requireConnection(req, res, project.id);
    if (!conn) return;
    const hcl = await requireSavedHcl(req, res, project);
    if (!hcl) return;
    const { owner, repo } = resolveRepository(req.body);
    const branch = gh.validateBranch(req.body?.branch);
    const manifest = normalizeManifest(req.body?.files, hcl, req.body?.path);

    const repoInfo = await gh.getRepo(conn.token, owner, repo);
    const base = gh.validateBranch(req.body?.baseBranch || repoInfo.defaultBranch);
    const baseSha = await gh.getBranchSha(conn.token, owner, repo, base);
    if (!baseSha) return res.status(404).json({ error: `Base branch "${base}" was not found.` });

    const existingPull = await gh.findPullRequestByHead(conn.token, owner, repo, branch, 'open');
    if (existingPull) {
      return res.status(200).json({
        pullRequest: existingPull,
        idempotent: true,
        verdict: 'approve',
        counts: { files: Object.keys(manifest).length },
      });
    }

    if (await gh.getBranchSha(conn.token, owner, repo, branch)) {
      return res.status(409).json({ error: `Branch "${branch}" already exists. Choose another branch name.` });
    }

    let createdBranch = false;
    try {
      await gh.createBranch(conn.token, owner, repo, branch, baseSha);
      createdBranch = true;
      const manifestFiles = Object.entries(manifest).map(([path, content]) => ({ path, content }));
      const report = reviewFiles(manifestFiles);
      const commit = await gh.putManifestFiles(conn.token, owner, repo, {
        branch,
        files: manifestFiles,
        message: `Update Terraform files from TFGen project "${project.name}"`,
      });
      const title = String(req.body?.title || `Update Terraform files from TFGen (${project.name})`).slice(0, 200);
      const body = [
        `Generated from TFGen project **${project.name}**.`,
        '',
        toMarkdownReport(report, { title: 'Automated review of the generated code' }),
      ].join('\n');
      const pr = await gh.createPullRequest(conn.token, owner, repo, { title, head: branch, base, body });
      githubWritesTotal.inc({ operation: 'pull_request', status: 'succeeded' });
      return res.status(201).json({ pullRequest: pr, commit, verdict: report.verdict, counts: report.counts });
    } catch (err) {
      if (createdBranch) {
        try {
          await gh.deleteBranch(conn.token, owner, repo, branch);
        } catch (_) {
          githubOrphanedWritesTotal.inc({ operation: 'pull_request' });
        }
      }
      throw err;
    }
  } catch (err) {
    return sendError(req, res, err);
  }
});

module.exports = router;
module.exports.loadModuleFiles = loadModuleFiles;
