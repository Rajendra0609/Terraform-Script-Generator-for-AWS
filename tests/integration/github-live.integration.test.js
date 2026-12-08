'use strict';

const gh = require('../../backend/services/githubClient');

const LIVE_TOKEN = process.env.LIVE_GITHUB_TOKEN;
const LIVE_OWNER = process.env.LIVE_GITHUB_OWNER;
const LIVE_REPO = process.env.LIVE_GITHUB_REPO;
const LIVE_BASE = process.env.LIVE_GITHUB_BASE || 'main';
const liveEnabled = Boolean(LIVE_TOKEN && LIVE_OWNER && LIVE_REPO);

(liveEnabled ? describe : describe.skip)('live GitHub isolated-repository smoke', () => {
  jest.setTimeout(60000);

  test('creates, updates, and cleans up a branch and pull request', async () => {
    const branch = `tfgen-live-${Date.now()}`;
    let prNumber = null;

    try {
      const baseSha = await gh.getBranchSha(LIVE_TOKEN, LIVE_OWNER, LIVE_REPO, LIVE_BASE);
      expect(baseSha).toBeTruthy();
      await gh.createBranch(LIVE_TOKEN, LIVE_OWNER, LIVE_REPO, branch, baseSha);

      await gh.putFile(LIVE_TOKEN, LIVE_OWNER, LIVE_REPO, {
        path: 'tfgen-live/main.tf',
        branch,
        message: 'TFGen live integration smoke',
        content: 'terraform {\n  required_version = ">= 1.5.0"\n}\n',
      });

      const pr = await gh.createPullRequest(LIVE_TOKEN, LIVE_OWNER, LIVE_REPO, {
        title: 'TFGen live integration smoke',
        head: branch,
        base: LIVE_BASE,
        body: 'Automated isolated-repository cleanup test.',
      });
      prNumber = pr.number;
      expect(pr.number).toBeGreaterThan(0);
    } finally {
      if (prNumber) {
        await gh.closePullRequest(LIVE_TOKEN, LIVE_OWNER, LIVE_REPO, prNumber).catch(() => {});
      }
      await gh.deleteBranch(LIVE_TOKEN, LIVE_OWNER, LIVE_REPO, branch).catch(() => {});
    }
  });
});
