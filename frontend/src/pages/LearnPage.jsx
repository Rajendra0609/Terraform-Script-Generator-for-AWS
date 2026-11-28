import React from 'react';
import { useNavigate } from 'react-router-dom';
import HclExplainer from '../components/HclExplainer';
import { useTheme } from '../contexts/ThemeContext';
import { useProjectContext } from '../hooks/useProjectContext';

export default function LearnPage() {
  const { c } = useTheme();
  const nav = useNavigate();
  const context = useProjectContext();

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: c.bg }}>
      <div style={{ height: 44, flexShrink: 0, borderBottom: `1px solid ${c.bd}`, background: c.bg2, display: 'flex', alignItems: 'center', padding: '0 16px', gap: 10 }}>
        <button onClick={() => nav(context.projectId ? `/builder/${context.projectId}` : '/dashboard')} style={{ border: `1px solid ${c.bd}`, background: c.bg, color: c.fg2, borderRadius: 7, padding: '5px 10px', cursor: 'pointer', fontSize: 12 }}>
          ← Back
        </button>
        <div style={{ fontSize: 13, fontWeight: 800, color: c.fg }}>{context.project?.name || 'Terraform Learning'}</div>
      </div>
      {context.loading ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.fg3 }}>Loading project context…</div>
      ) : context.error ? (
        <div style={{ padding: 24, color: '#DC2626' }}>{context.error}</div>
      ) : (
        <HclExplainer hcl={context.hcl} c={c} />
      )}
    </div>
  );
}
