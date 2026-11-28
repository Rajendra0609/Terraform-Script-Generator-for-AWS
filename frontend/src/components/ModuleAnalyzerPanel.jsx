import React, { useState } from 'react';
import { modulesAPI } from '../api/client';

export default function ModuleAnalyzerPanel({ c, hcl, onClose }) {
  const [files, setFiles] = useState([{ path: 'main.tf', content: hcl || '' }]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const run = async (kind) => {
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const validFiles = files.filter((f) => f.path.trim() && f.content.trim());
      if (!validFiles.length) throw new Error('Add at least one Terraform file');
      const r = kind === 'analyze'
        ? await modulesAPI.analyze(validFiles)
        : kind === 'review'
          ? await modulesAPI.review(validFiles)
          : kind === 'autofix'
            ? await modulesAPI.autofix(validFiles)
            : await modulesAPI.docs(validFiles, 'TFGen Module');
      setResult(r.data);
    } catch (e) {
      setError(e.response?.data?.error || e.message || 'Module analysis failed');
    } finally {
      setLoading(false);
    }
  };

  const overlay = { position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 };
  const panel = { width: 980, maxWidth: '96vw', height: '86vh', background: c.bg, border: `1px solid ${c.bd}`, borderRadius: 14, display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 24px 70px rgba(0,0,0,.35)' };
  const input = { width: '100%', boxSizing: 'border-box', background: c.bg3, border: `1px solid ${c.bd}`, borderRadius: 8, color: c.fg, padding: '9px 10px', outline: 'none', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' };
  const button = { border: 'none', borderRadius: 8, padding: '8px 12px', fontWeight: 700, fontSize: 12, cursor: 'pointer' };

  return (
    <div style={overlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div style={panel}>
        <div style={{ padding: '14px 18px', borderBottom: `1px solid ${c.bd}`, display: 'flex', alignItems: 'center' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 800, color: c.fg }}>Terraform Module Analyzer</div>
            <div style={{ fontSize: 11, color: c.fg3 }}>Inventory, dependency graph, security review, safe fixes, and documentation</div>
          </div>
          <button onClick={onClose} style={{ ...button, background: c.bg3, color: c.fg }}>Close</button>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '42% 58%' }}>
          <div style={{ borderRight: `1px solid ${c.bd}`, padding: 14, overflowY: 'auto' }}>
            {error && <div style={{ marginBottom: 10, padding: '9px 10px', borderRadius: 8, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#B91C1C', fontSize: 12 }}>{error}</div>}
            {files.map((file, index) => (
              <div key={index} style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                  <input value={file.path} onChange={(e) => setFiles((prev) => prev.map((f, i) => i === index ? { ...f, path: e.target.value } : f))} style={{ ...input, flex: 1, fontFamily: 'inherit' }} placeholder="main.tf" />
                  {files.length > 1 && <button onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))} style={{ ...button, background: '#FEE2E2', color: '#991B1B' }}>Remove</button>}
                </div>
                <textarea value={file.content} onChange={(e) => setFiles((prev) => prev.map((f, i) => i === index ? { ...f, content: e.target.value } : f))} rows={16} style={{ ...input, resize: 'vertical' }} />
              </div>
            ))}
            <button onClick={() => setFiles((prev) => [...prev, { path: `file-${prev.length + 1}.tf`, content: '' }])} style={{ ...button, background: c.bg3, color: c.fg, marginRight: 6 }}>Add file</button>
            <button onClick={() => setFiles([{ path: 'main.tf', content: hcl || '' }])} style={{ ...button, background: c.bg3, color: c.fg }}>Reset to project HCL</button>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
              {[
                ['analyze', 'Analyze'],
                ['review', 'Security review'],
                ['autofix', 'Safe autofix'],
                ['docs', 'Generate docs'],
              ].map(([kind, label]) => (
                <button key={kind} onClick={() => run(kind)} disabled={loading} style={{ ...button, background: c.accent, color: '#FFFFFF', opacity: loading ? 0.5 : 1 }}>{loading ? 'Working...' : label}</button>
              ))}
            </div>
          </div>

          <div style={{ overflowY: 'auto', padding: 14 }}>
            {!result && <div style={{ color: c.fg3, fontSize: 12, textAlign: 'center', paddingTop: 80 }}>Choose an analysis action to inspect this module.</div>}
            {result && (
              <>
                {result.files && (
                  <div style={{ marginBottom: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {result.files.map((f) => (
                      <div key={f.path} style={{ border: `1px solid ${c.bd}`, borderRadius: 8, padding: 8, background: c.bg2, minWidth: 180 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: c.fg }}>{f.path}</div>
                        {f.after && <pre style={{ margin: '8px 0 0', maxHeight: 200, overflowY: 'auto', fontSize: 10, whiteSpace: 'pre-wrap', color: c.fg2 }}>{f.after}</pre>}
                      </div>
                    ))}
                  </div>
                )}
                {result.markdown && (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: c.fg, marginBottom: 6 }}>Generated documentation</div>
                    <pre style={{ margin: 0, padding: 12, maxHeight: 300, overflowY: 'auto', background: c.bg3, color: c.fg, borderRadius: 8, fontSize: 11, whiteSpace: 'pre-wrap' }}>{result.markdown}</pre>
                  </div>
                )}
                {result.mermaid && (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: c.fg, marginBottom: 6 }}>Mermaid graph</div>
                    <pre style={{ margin: 0, padding: 12, maxHeight: 220, overflowY: 'auto', background: c.bg3, color: c.fg, borderRadius: 8, fontSize: 11, whiteSpace: 'pre-wrap' }}>{result.mermaid}</pre>
                  </div>
                )}
                <pre style={{ margin: 0, padding: 12, maxHeight: 500, overflowY: 'auto', background: c.bg3, color: c.fg, borderRadius: 8, fontSize: 11, whiteSpace: 'pre-wrap' }}>{JSON.stringify(result, null, 2)}</pre>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
