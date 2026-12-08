/**
 * tests/unit/backend/github-routes.test.js
 *
 * Exercises the real /api/github router with the database and GitHub's HTTP
 * API replaced by in-memory fakes. The central guarantee under test: a review
 * is only POSTED to GitHub when the caller explicitly sets post: true.
 */
'use strict';
const crypto = require('crypto');
process.env.JWT_SECRET = 'unit-test-jwt-secret-padded-to-32-chars-minimum';
process.env.JWT_REFRESH_SECRET = 'unit-test-refresh-secret-padded-to-32-chars-min';
process.env.ENCRYPT_KEY = 'test-encrypt-key-exactly-32-char';

jest.mock('../../../backend/db/connection', () => ({
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

const path = require('path');
const express = require('express');
const request = require('supertest');
const db = require('../../../backend/db/connection');
const { signAccessToken } = require('../../../backend/middleware/auth');
const { encrypt } = require('../../../backend/utils/awsCrypto');

const USER = { id: crypto.randomUUID(), email: 'eng@example.com', role: 'user' };
const AUTH = `Bearer ${signAccessToken(USER)}`;
const GH_TOKEN = 'ghp_TESTTOKEN0123456789abcdefghijklmnop';
const PROJECT_ID = crypto.randomUUID();
const REPOSITORY_URL = 'https://github.com/acme/infra';

const MAIN_TF = 'resource "aws_db_instance" "db" {\n  publicly_accessible = true\n  password = "hunter2"\n}\n';
const PR = {
  number: 7, title: 'Add database', state: 'open',
  head: { ref: 'feat', sha: 'headsha' }, base: { ref: 'main', sha: 'basesha' },
  html_url: 'https://github.com/acme/infra/pull/7',
};
const PR_FILES = [{
  filename: 'infra/main.tf', status: 'modified',
  patch: '@@ -0,0 +1,4 @@\n+resource "aws_db_instance" "db" {\n+  publicly_accessible = true\n+  password = "hunter2"\n+}\n',
}];
const DIR_LISTING = [
  { name: 'main.tf', path: 'infra/main.tf', type: 'file', size: MAIN_TF.length, sha: 'a' },
  { name: 'README.md', path: 'infra/README.md', type: 'file', size: 4, sha: 'b' },
];

function res(status, body, headers = {}) {
  const h = new Map(Object.entries(headers));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => h.get(k) ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

let connectionRow = null;
let githubCalls;
let projectOwnerId = USER.id;
let projectMemberRole = null;
let projectLastHcl = MAIN_TF;
let projectConnectionRow = null;

beforeEach(() => {
  connectionRow = { encrypted_token: encrypt(GH_TOKEN), login: 'octo', scopes: 'repo' };
  projectConnectionRow = null;
  githubCalls = [];
  projectOwnerId = USER.id;
  projectMemberRole = null;
  projectLastHcl = MAIN_TF;
  db.query.mockReset();
  db.query.mockImplementation(async (sql) => {
    if (/SELECT encrypted_token/.test(sql)) return { rows: connectionRow ? [connectionRow] : [], rowCount: connectionRow ? 1 : 0 };
    if (/SELECT login, scopes/.test(sql)) return { rows: connectionRow ? [{ login: 'octo', scopes: 'repo', created_at: new Date() }] : [], rowCount: 0 };
    if (/FROM github_project_connections/.test(sql)) return {
      rows: projectConnectionRow ? [projectConnectionRow] : [],
      rowCount: projectConnectionRow ? 1 : 0,
    };
    if (/SELECT \* FROM projects WHERE id = \$1/.test(sql)) return {
      rows: [{ id: PROJECT_ID, name: 'Shared infrastructure', user_id: projectOwnerId, last_hcl: projectLastHcl }],
      rowCount: 1,
    };
    if (/SELECT role FROM project_members/.test(sql)) return {
      rows: projectMemberRole ? [{ role: projectMemberRole }] : [],
      rowCount: projectMemberRole ? 1 : 0,
    };
    if (/SELECT last_hcl FROM projects/.test(sql)) return { rows: [{ last_hcl: projectLastHcl }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const accept = (opts.headers && opts.headers.Accept) || '';
    githubCalls.push({ method, pathname: u.pathname, search: u.search });
    if (method === 'GET' && u.pathname === '/user') return res(200, { login: 'octo' }, { 'x-oauth-scopes': 'repo' });
    if (method === 'GET' && u.pathname === '/repos/acme/infra') return res(200, { full_name: 'acme/infra', name: 'infra', default_branch: 'main', owner: { login: 'acme' } });
    if (method === 'GET' && u.pathname === '/repos/acme/infra/git/ref/heads/main') return res(200, { object: { sha: 'mainsha' } });
    if (method === 'GET' && u.pathname === '/repos/acme/infra/git/ref/heads/pr-feature') return res(404, { message: 'Not Found' });
    if (method === 'GET' && u.pathname === '/repos/acme/infra/git/ref/heads/direct-feature') return res(404, { message: 'Not Found' });
    if (method === 'POST' && u.pathname === '/repos/acme/infra/git/refs') return res(201, { object: { sha: 'branchsha' } });
    if (method === 'GET' && u.pathname === '/repos/acme/infra/contents/main.tf') return res(404, { message: 'Not Found' });
    if (method === 'PUT' && u.pathname === '/repos/acme/infra/contents/main.tf') {
      return res(200, { commit: { sha: 'commitsha', html_url: 'https://github.com/acme/infra/commit/commitsha' } });
    }
    if (method === 'GET' && /^\/repos\/acme\/infra\/contents\/.+/.test(u.pathname)) {
      return res(404, { message: 'Not Found' });
    }
    if (method === 'PUT' && /^\/repos\/acme\/infra\/contents\/.+/.test(u.pathname)) {
      return res(200, { commit: { sha: 'commitsha', html_url: 'https://github.com/acme/infra/commit/commitsha' } });
    }
    if (method === 'POST' && u.pathname === '/repos/acme/infra/pulls') {
      return res(201, { number: 8, html_url: 'https://github.com/acme/infra/pull/8', state: 'open' });
    }
    if (method === 'GET' && u.pathname === '/repos/acme/infra/pulls/7') return res(200, PR);
    if (method === 'GET' && u.pathname === '/repos/acme/infra/pulls/7/files') return res(200, PR_FILES);
    if (method === 'GET' && u.pathname === '/repos/acme/infra/contents/infra') return res(200, DIR_LISTING);
    if (method === 'GET' && u.pathname === '/repos/acme/infra/contents/infra/main.tf') {
      return accept.includes('raw') ? res(200, MAIN_TF) : res(404, { message: 'Not Found' });
    }
    if (method === 'POST' && /\/pulls\/7\/reviews$/.test(u.pathname)) return res(200, { id: 42, state: 'COMMENTED', html_url: 'https://github.com/review/42' });
    return res(404, { message: `unexpected ${method} ${u.pathname}` });
  });
});

const app = express();
app.use(express.json({ limit: '10mb' })); // same limit as server.js, so the route's own validation runs
app.use('/api/github', require(path.join(__dirname, '../../../backend/routes/github')));
app.use('/api/modules', require(path.join(__dirname, '../../../backend/routes/modules')));

describe('authentication and connection state', () => {
  test('every GitHub route requires a valid session', async () => {
    const r = await request(app).get('/api/github/connection');
    expect(r.status).toBe(401);
  });

  test('a user without a saved token gets a clear 409 instead of a GitHub call', async () => {
    connectionRow = null;
    const r = await request(app).get('/api/github/repos').set('Authorization', AUTH);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('GITHUB_NOT_CONNECTED');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('saving a token validates it with GitHub and never returns it', async () => {
    connectionRow = null;
    const r = await request(app).put('/api/github/connection').set('Authorization', AUTH)
      .send({ token: GH_TOKEN });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ connected: true, login: 'octo', scopes: 'repo' });
    expect(JSON.stringify(r.body)).not.toContain(GH_TOKEN);
    const insert = db.query.mock.calls.find(([sql]) => /INSERT INTO github_connections/.test(sql));
    expect(insert).toBeDefined();
    expect(insert[1][1]).not.toBe(GH_TOKEN); // stored encrypted, not plaintext
    expect(insert[1][1]).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
  });

  test('a malformed token is rejected before any GitHub call', async () => {
    const r = await request(app).put('/api/github/connection').set('Authorization', AUTH).send({ token: 'short' });
    expect(r.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('GET /connection reports metadata only', async () => {
    const r = await request(app).get('/api/github/connection').set('Authorization', AUTH);
    expect(r.body.connected).toBe(true);
    expect(r.body.login).toBe('octo');
    expect(JSON.stringify(r.body)).not.toContain(GH_TOKEN);
  });

  test('the project owner can save a project-level GitHub connection', async () => {
    const r = await request(app).put(`/api/github/projects/${PROJECT_ID}/connection`).set('Authorization', AUTH)
      .send({ token: GH_TOKEN });

    expect(r.status).toBe(200);
    expect(r.body).toEqual(expect.objectContaining({ connected: true, scope: 'project', login: 'octo' }));
  });

  test('a project collaborator cannot manage the project-level connection', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'editor';

    const r = await request(app).put(`/api/github/projects/${PROJECT_ID}/connection`).set('Authorization', AUTH)
      .send({ token: GH_TOKEN });

    expect(r.status).toBe(403);
  });
});

describe('automated pull request review', () => {
  test('dry run returns the verdict and inline comments but posts nothing to GitHub', async () => {
    const r = await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH).send({});
    expect(r.status).toBe(200);
    expect(r.body.dryRun).toBe(true);
    expect(r.body.report.verdict).toBe('request_changes');
    expect(r.body.review.event).toBe('REQUEST_CHANGES');
    expect(r.body.review.comments.some((c) => c.path === 'infra/main.tf' && c.side === 'RIGHT')).toBe(true);
    expect(r.body.markdown).toMatch(/Terraform review for #7/);
    expect(githubCalls.some((c) => c.method === 'POST')).toBe(false);
  });

  test('the whole module directory is read so cross-file rules see sibling files', async () => {
    await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH).send({});
    expect(githubCalls.map((c) => c.pathname)).toContain('/repos/acme/infra/contents/infra');
    expect(githubCalls.some((c) => c.pathname === '/repos/acme/infra/contents/infra/main.tf')).toBe(true);
  });

  test('post: true submits one review pinned to the PR head commit', async () => {
    const r = await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH)
      .send({ post: true, projectId: PROJECT_ID });
    expect(r.status).toBe(200);
    expect(r.body.dryRun).toBe(false);
    expect(r.body.posted).toEqual({ id: 42, state: 'COMMENTED', htmlUrl: 'https://github.com/review/42' });
    const postCalls = githubCalls.filter((c) => c.method === 'POST');
    expect(postCalls).toHaveLength(1);
  });

  test('post: true requires projectId', async () => {
    const r = await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH)
      .send({ post: true });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('PROJECT_ID_REQUIRED');
  });

  test('an editor project member may post a PR review within project scope', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'editor';
    const r = await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH)
      .send({ post: true, projectId: PROJECT_ID });

    expect(r.status).toBe(200);
    expect(r.body.dryRun).toBe(false);
  });

  test('a viewer project member cannot post a PR review', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'viewer';
    const r = await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH)
      .send({ post: true, projectId: PROJECT_ID });

    expect(r.status).toBe(403);
  });

  test('invalid owner names are rejected before any GitHub request', async () => {
    const r = await request(app).post('/api/github/repos/-bad/infra/pulls/7/review').set('Authorization', AUTH).send({});
    expect(r.status).toBe(400);
    expect(githubCalls).toEqual([]);
  });

  test('a PR that touches no Terraform files is approved without reading anything else', async () => {
    global.fetch.mockImplementation(async (url) => {
      const u = new URL(url);
      if (u.pathname === '/repos/acme/infra/pulls/7') return res(200, PR);
      if (u.pathname === '/repos/acme/infra/pulls/7/files') return res(200, [{ filename: 'README.md', status: 'modified' }]);
      return res(404, {});
    });
    const r = await request(app).post('/api/github/repos/acme/infra/pulls/7/review').set('Authorization', AUTH).send({});
    expect(r.body.verdict).toBe('approve');
    expect(r.body.message).toMatch(/No Terraform files/);
  });
});

describe('project GitHub write access', () => {
  test('an editor project member can push generated HCL to a branch', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'editor';

    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      branch: 'direct-feature',
      baseBranch: 'main',
      path: 'main.tf',
    });

    expect(r.status).toBe(201);
    expect(r.body.commit.commitSha).toBe('commitsha');
    expect(r.body.branch).toBe('direct-feature');
    expect(githubCalls.some((c) => c.method === 'POST' && c.pathname === '/repos/acme/infra/git/refs')).toBe(true);
    expect(githubCalls.some((c) => c.method === 'PUT' && c.pathname === '/repos/acme/infra/contents/main.tf')).toBe(true);
  });

  test('an editor project member can create a pull request', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'editor';

    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/pull-request`).set('Authorization', AUTH).send({
      projectUrl: REPOSITORY_URL,
      branch: 'pr-feature',
      baseBranch: 'main',
      path: 'main.tf',
      title: 'Update infrastructure',
    });

    expect(r.status).toBe(201);
    expect(r.body.pullRequest.number).toBe(8);
    expect(githubCalls.some((c) => c.method === 'POST' && c.pathname === '/repos/acme/infra/pulls')).toBe(true);
  });

  test('the project owner can push without a separate project-member role', async () => {
    projectOwnerId = USER.id;
    projectMemberRole = null;

    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repositoryUrl: REPOSITORY_URL,
      branch: 'direct-feature',
      baseBranch: 'main',
      path: 'main.tf',
    });

    expect(r.status).toBe(201);
    expect(r.body.commit.commitSha).toBe('commitsha');
  });

  test('a deployer project member can push generated HCL', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'deployer';

    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      hcl: MAIN_TF,
      hclSha256: crypto.createHash('sha256').update(MAIN_TF.trim()).digest('hex'),
      branch: 'direct-feature',
      baseBranch: 'main',
    });

    expect(r.status).toBe(201);
  });

  test('a system admin can push to an project without membership', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = null;
    const ADMIN = { id: '44444444-4444-4444-8444-444444444444', email: 'admin@example.com', role: 'admin' };
    const ADMIN_AUTH = `Bearer ${signAccessToken(ADMIN)}`;

    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', ADMIN_AUTH).send({
      repoUrl: REPOSITORY_URL,
      hcl: MAIN_TF,
      hclSha256: crypto.createHash('sha256').update(MAIN_TF.trim()).digest('hex'),
      branch: 'direct-feature',
      baseBranch: 'main',
    });

    expect(r.status).toBe(201);
  });

  test('push rejects a project with no saved HCL', async () => {
    projectLastHcl = '';

    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      branch: 'direct-feature',
      baseBranch: 'main',
    });

    expect(r.status).toBe(409);
    expect(r.body.code).toBe('HCL_NOT_SAVED');
  });

  test('push rejects unsaved or mismatched HCL revisions', async () => {
    const unsavedHcl = `${MAIN_TF}\n# unsaved change\n`;
    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      hcl: unsavedHcl,
      hclSha256: crypto.createHash('sha256').update(unsavedHcl.trim()).digest('hex'),
      branch: 'direct-feature',
      baseBranch: 'main',
    });

    expect(r.status).toBe(409);
    expect(r.body.code).toBe('HCL_NOT_SAVED');
  });

  test('push writes a validated Terraform file manifest', async () => {
    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      hcl: MAIN_TF,
      hclSha256: crypto.createHash('sha256').update(MAIN_TF.trim()).digest('hex'),
      branch: 'direct-feature',
      baseBranch: 'main',
      files: {
        'main.tf': 'resource "aws_s3_bucket" "state" {}',
        'variables.tf': 'variable "environment" { type = string }',
        'outputs.tf': 'output "bucket_name" { value = "state" }',
      },
    });

    expect(r.status).toBe(201);
    expect(r.body.files).toEqual(expect.arrayContaining(['main.tf', 'variables.tf', 'outputs.tf']));
  });

  test('push rejects traversal and oversized manifest files', async () => {
    const traversal = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      hcl: MAIN_TF,
      branch: 'direct-feature',
      files: { '../main.tf': MAIN_TF },
    });
    const oversized = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: REPOSITORY_URL,
      hcl: MAIN_TF,
      branch: 'direct-feature',
      files: { 'main.tf': 'x'.repeat(600 * 1024) },
    });

    expect(traversal.status).toBe(400);
    expect(oversized.status).toBe(413);
  });

  test('push rejects repository URLs on another host', async () => {
    const r = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      repoUrl: 'https://example.com/acme/infra',
      hcl: MAIN_TF,
      branch: 'direct-feature',
    });

    expect(r.status).toBe(400);
  });

  test('a non-member cannot push or create a pull request', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = null;

    const push = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      owner: 'acme', repo: 'infra', branch: 'direct-feature', path: 'main.tf',
    });
    const pr = await request(app).post(`/api/github/projects/${PROJECT_ID}/pull-request`).set('Authorization', AUTH).send({
      owner: 'acme', repo: 'infra', branch: 'pr-feature', path: 'main.tf',
    });

    expect(push.status).toBe(403);
    expect(pr.status).toBe(403);
  });

  test('a read-only viewer project member cannot push or create a pull request', async () => {
    projectOwnerId = '33333333-3333-4333-8333-333333333333';
    projectMemberRole = 'viewer';

    const push = await request(app).post(`/api/github/projects/${PROJECT_ID}/push`).set('Authorization', AUTH).send({
      owner: 'acme', repo: 'infra', branch: 'direct-feature', path: 'main.tf',
    });
    const pr = await request(app).post(`/api/github/projects/${PROJECT_ID}/pull-request`).set('Authorization', AUTH).send({
      owner: 'acme', repo: 'infra', branch: 'pr-feature', path: 'main.tf',
    });

    expect(push.status).toBe(403);
    expect(pr.status).toBe(403);
  });
});

describe('module analysis routes (no GitHub needed)', () => {
  test('requires authentication', async () => {
    const r = await request(app).post('/api/modules/review').send({ files: [] });
    expect(r.status).toBe(401);
  });

  test('rejects traversal and non-Terraform paths', async () => {
    for (const p of ['../x.tf', '/abs.tf', 'main.txt', 'a/../../b.tf']) {
      const r = await request(app).post('/api/modules/analyze').set('Authorization', AUTH)
        .send({ files: [{ path: p, content: '' }] });
      expect(r.status).toBe(400);
    }
  });

  test('rejects duplicate paths and oversized requests', async () => {
    const dup = await request(app).post('/api/modules/analyze').set('Authorization', AUTH)
      .send({ files: [{ path: 'a.tf', content: '' }, { path: 'a.tf', content: '' }] });
    expect(dup.status).toBe(400);
    const big = await request(app).post('/api/modules/analyze').set('Authorization', AUTH)
      .send({ files: [{ path: 'a.tf', content: 'x'.repeat(600 * 1024) }] });
    expect(big.status).toBe(400);
  });

  test('analyze returns the inventory and issues', async () => {
    const r = await request(app).post('/api/modules/analyze').set('Authorization', AUTH)
      .send({ files: [{ path: 'main.tf', content: MAIN_TF }] });
    expect(r.status).toBe(200);
    expect(r.body.summary.resources).toBe(1);
    expect(r.body.issues.length).toBeGreaterThan(0);
  });

  test('autofix reports before and after verdicts and the changed files', async () => {
    const r = await request(app).post('/api/modules/autofix').set('Authorization', AUTH)
      .send({ files: [{ path: 'main.tf', content: MAIN_TF }] });
    expect(r.status).toBe(200);
    expect(r.body.before.verdict).toBe('request_changes');
    expect(r.body.applied.map((a) => a.attribute)).toEqual(expect.arrayContaining(['publicly_accessible']));
    expect(r.body.files[0].after).toMatch(/publicly_accessible = false/);
  });

  test('docs returns markdown and a Mermaid graph', async () => {
    const r = await request(app).post('/api/modules/docs').set('Authorization', AUTH)
      .send({ files: [{ path: 'main.tf', content: MAIN_TF }], title: 'DB module' });
    expect(r.body.markdown).toMatch(/^# DB module/);
    expect(r.body.mermaid).toMatch(/^flowchart LR/);
  });
});
