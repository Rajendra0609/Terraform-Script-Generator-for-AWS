/* global globalThis */

import React, { useCallback, useEffect, useState } from 'react';
import { githubAPI } from '../api/client';
import { useAuth } from '../contexts/AuthContext';

export default function GitHubPanel({ c, projectId, project, hcl, splitFiles, onClose }) {
  const { user } = useAuth();
  const [connection, setConnection] = useState(null);
  const [token, setToken] = useState('');
  const [repos, setRepos] = useState([]);
  const [pulls, setPulls] = useState([]);
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('tfgen-update');
  const [baseBranch, setBaseBranch] = useState('');
  const [path, setPath] = useState('main.tf');
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const projectRole = project?._memberRole
    || (project && user && project.user_id === user.id ? 'owner' : '')
    || (user?.role === 'admin' ? 'admin' : '');
  const canWrite = ['owner', 'editor', 'deployer', 'admin'].includes(projectRole);
  const canManageConnection = projectRole === 'owner' || projectRole === 'admin';

  const sha256Text = async (value) => {
    if (!globalThis.crypto?.subtle) return '';
    const normalized = String(value || '').replace(/\r\n/g, '\n').trim();
    const bytes = new TextEncoder().encode(normalized);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  };

  const loadConnection = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = projectId
        ? await githubAPI.projectConnection(projectId)
        : await githubAPI.connection();
      setConnection(r.data);
      if (r.data?.connected) {
        const reposRes = await githubAPI.repos({ per_page: 50 });
        setRepos(reposRes.data?.repos || []);
      }
    } catch (e) {
      setError(e.response?.data?.error || 'Could not load GitHub connection');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { loadConnection(); }, [loadConnection]);

  const saveConnection = async () => {
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const r = projectId && canManageConnection
        ? await githubAPI.saveProjectConnection(projectId, token.trim())
        : await githubAPI.saveConnection(token.trim());
      setConnection(r.data);
      setToken('');
      await loadConnection();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not connect GitHub');
    } finally {
      setLoading(false);
    }
  };

  const disconnect = async () => {
    setLoading(true);
    setError('');
    try {
      if (projectId && connection?.scope === 'project' && canManageConnection) {
        await githubAPI.deleteProjectConnection(projectId);
      } else {
        await githubAPI.deleteConnection();
      }
      setConnection({ connected: false });
      setRepos([]);
      setPulls([]);
      setOwner('');
      setRepo('');
      setRepoUrl('');
    } catch (e) {
      setError(e.response?.data?.error || 'Could not disconnect GitHub');
    } finally {
      setLoading(false);
    }
  };

  const updateRepositoryUrl = (value) => {
    setRepoUrl(value);
    const input = value.trim();
    let nextOwner = '';
    let nextRepo = '';

    try {
      if (/^[A-Za-z0-9][A-Za-z0-9.-]*\/[A-Za-z0-9._-]+\/?$/.test(input)) {
        [nextOwner, nextRepo] = input.replace(/\/+$/, '').split('/');
      } else {
        const parsed = new URL(input);
        const segments = parsed.pathname.split('/').filter(Boolean);
        if (segments.length === 2) {
          [nextOwner, nextRepo] = segments;
        }
      }
      if (nextRepo.endsWith('.git')) nextRepo = nextRepo.slice(0, -4);
    } catch (_) {
      nextOwner = '';
      nextRepo = '';
    }

    setOwner(nextOwner);
    setRepo(nextRepo);
  };

  const loadPulls = async (selectedOwner, selectedRepo, defaultBranch = '', repositoryUrl = '') => {
    setOwner(selectedOwner);
    setRepo(selectedRepo);
    setRepoUrl(repositoryUrl || `https://github.com/${selectedOwner}/${selectedRepo}`);
    setBaseBranch(defaultBranch || '');
    setLoading(true);
    setError('');
    try {
      const r = await githubAPI.pulls(selectedOwner, selectedRepo, 'open');
      setPulls(r.data?.pulls || []);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not load pull requests');
    } finally {
      setLoading(false);
    }
  };

  const reviewPull = async (number) => {
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const r = await githubAPI.reviewPull(owner, repo, number, false, projectId);
      setResult(r.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not review pull request');
    } finally {
      setLoading(false);
    }
  };

  const openPullRequest = async () => {
    if (!owner || !repo) {
      setError('Select a repository first');
      return;
    }
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const hclValue = String(hcl || '');
      const hclSha256 = await sha256Text(hclValue);
      const r = await githubAPI.openProjectPullRequest(projectId, {
        repoUrl, owner, repo, branch, baseBranch: baseBranch || undefined, path, title: title || undefined,
        hcl: hclValue,
        hclSha256,
        files: splitFiles || undefined,
      });
      setResult(r.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not open pull request');
    } finally {
      setLoading(false);
    }
  };

  const pushProjectBranch = async () => {
    if (!owner || !repo) {
      setError('Select a repository first');
      return;
    }
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const hclValue = String(hcl || '');
      const hclSha256 = await sha256Text(hclValue);
      const r = await githubAPI.pushProjectBranch(projectId, {
        repoUrl, owner, repo, branch, baseBranch: baseBranch || undefined, path,
        hcl: hclValue,
        hclSha256,
        files: splitFiles || undefined,
      });
      setResult(r.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not push to the GitHub branch');
    } finally {
      setLoading(false);
    }
  };

  const overlay = { position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 };
  const panel = { width: 920, maxWidth: '96vw', maxHeight: '90vh', overflow: 'hidden', background: c.bg, border: `1px solid ${c.bd}`, borderRadius: 14, display: 'flex', flexDirection: 'column', boxShadow: '0 24px 70px rgba(0,0,0,.35)' };
  const input = { width: '100%', boxSizing: 'border-box', background: c.bg3, border: `1px solid ${c.bd}`, borderRadius: 8, color: c.fg, padding: '9px 10px', outline: 'none', fontSize: 12 };
  const button = { border: 'none', borderRadius: 8, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: 'pointer' };

  return (
    <div style={overlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div style={panel}>
        <div style={{ padding: '16px 18px', borderBottom: `1px solid ${c.bd}`, display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: c.fg }}>GitHub Integration</div>
            <div style={{ fontSize: 11, color: c.fg3 }}>
              {connection?.connected
                ? `Connected as ${connection.login}${connection?.scope ? ` · ${connection.scope} connection` : ''}${connection?.scopes ? ` · scopes: ${connection.scopes}` : ''}`
                : 'Connect a personal or project access token'}
            </div>
          </div>
          <button onClick={onClose} style={{ ...button, background: c.bg3, color: c.fg }}>Close</button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 18 }}>
          {error && <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#B91C1C', fontSize: 12 }}>{error}</div>}

          {!connection?.connected ? (
            <div style={{ maxWidth: 620, margin: '30px auto', textAlign: 'center' }}>
              <div style={{ fontSize: 32, marginBottom: 8 }}>GitHub</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14, textAlign: 'left' }}>
                <div>
                  <div style={{ fontSize: 10, color: c.fg3, marginBottom: 4 }}>Signed-in user</div>
                  <input value={user?.email || connection?.login || ''} readOnly placeholder="Unknown user" style={input} />
                </div>
                <div>
                  <div style={{ fontSize: 10, color: c.fg3, marginBottom: 4 }}>TFGen project ID</div>
                  <input value={projectId || ''} readOnly placeholder="No project selected" style={input} />
                </div>
              </div>
              <div style={{ fontSize: 10, color: c.fg3, marginBottom: 10 }}>
                Project role: {projectRole || 'read-only'} · Connection: {connection?.scope || 'none'} · PAT scopes: {connection?.scopes || 'not reported'}
              </div>
              <div style={{ fontSize: 13, color: c.fg2, marginBottom: 14 }}>Paste a fine-grained or classic token with repository contents and pull request permissions.</div>
              <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_..." style={{ ...input, marginBottom: 10 }} />
              <button onClick={saveConnection} disabled={!token.trim() || loading} style={{ ...button, background: c.accent, color: '#FFFFFF', opacity: !token.trim() || loading ? 0.5 : 1 }}>
                {projectId && canManageConnection ? 'Connect project GitHub' : 'Connect personal GitHub'}
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: 16, minHeight: 420 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 800, color: c.fg }}>Repositories</div>
                  <button onClick={disconnect} style={{ border: 'none', background: 'transparent', color: '#DC2626', cursor: 'pointer', fontSize: 11 }}>Disconnect</button>
                </div>
                <div style={{ maxHeight: 390, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {repos.map((r) => (
                    <button key={r.fullName || r.id} onClick={() => loadPulls(r.owner?.login || r.owner || '', r.name, r.defaultBranch, r.htmlUrl)}
                      style={{ textAlign: 'left', border: `1px solid ${repo === r.name ? c.accent : c.bd}`, borderRadius: 8, background: repo === r.name ? c.accent + '10' : c.bg2, color: c.fg, padding: '9px 10px', cursor: 'pointer' }}>
                      <div style={{ fontSize: 12, fontWeight: 700 }}>{r.fullName || r.name}</div>
                      <div style={{ fontSize: 10, color: c.fg3 }}>{r.defaultBranch || 'default'}</div>
                    </button>
                  ))}
                  {!loading && repos.length === 0 && <div style={{ fontSize: 12, color: c.fg3, padding: 12 }}>No repositories returned. Connect a fine-grained or classic token that can access the target repository.</div>}
                </div>
              </div>

              <div style={{ borderLeft: `1px solid ${c.bd}`, paddingLeft: 16 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
                  <div>
                    <div style={{ fontSize: 10, color: c.fg3, marginBottom: 4 }}>Signed-in user</div>
                    <input value={user?.email || connection?.login || ''} readOnly placeholder="Unknown user" style={input} />
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: c.fg3, marginBottom: 4 }}>TFGen project ID</div>
                    <input value={projectId || ''} readOnly placeholder="No project selected" style={input} />
                  </div>
                </div>
                <div style={{ fontSize: 12, fontWeight: 800, color: c.fg, marginBottom: 10 }}>Open pull requests</div>
                {pulls.length === 0 ? (
                  <div style={{ fontSize: 12, color: c.fg3, marginBottom: 18 }}>Select a repository to view pull requests.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
                    {pulls.map((pr) => (
                      <div key={pr.number} style={{ border: `1px solid ${c.bd}`, borderRadius: 8, padding: 10, background: c.bg2 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: c.fg }}>#{pr.number} {pr.title}</div>
                        <button onClick={() => reviewPull(pr.number)} disabled={loading} style={{ ...button, marginTop: 8, background: c.bg3, color: c.fg }}>Dry-run Terraform review</button>
                      </div>
                    ))}
                  </div>
                )}

                {canWrite ? (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 800, color: c.fg, marginBottom: 8 }}>Push or open pull request from project</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <input value={repoUrl} onChange={(e) => updateRepositoryUrl(e.target.value)} placeholder="GitHub repository URL (https://github.com/owner/repository)" style={{ ...input, gridColumn: '1 / -1' }} />
                      <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="Branch" style={input} />
                      <input value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} placeholder="Base branch (optional)" style={input} />
                      <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="main.tf" style={input} />
                      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Pull request title" style={input} />
                    </div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                      <button onClick={pushProjectBranch} disabled={loading || !owner || !repo || !projectId} style={{ ...button, background: c.bg3, color: c.fg, opacity: loading || !owner || !repo ? 0.5 : 1 }}>Push to branch</button>
                      <button onClick={openPullRequest} disabled={loading || !owner || !repo || !projectId} style={{ ...button, background: c.accent, color: '#FFFFFF', opacity: loading || !owner || !repo ? 0.5 : 1 }}>Create branch and pull request</button>
                    </div>
                  </>
                ) : (
                  <div style={{ marginTop: 8, padding: '10px 12px', borderRadius: 8, border: `1px solid ${c.bd}`, color: c.fg3, fontSize: 12 }}>
                    Read-only project role: branch push and pull-request creation are unavailable.
                  </div>
                )}

                {result && (
                  <pre style={{ marginTop: 12, padding: 10, maxHeight: 180, overflowY: 'auto', borderRadius: 8, background: c.bg3, color: c.fg, fontSize: 11, whiteSpace: 'pre-wrap' }}>{JSON.stringify(result, null, 2)}</pre>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
