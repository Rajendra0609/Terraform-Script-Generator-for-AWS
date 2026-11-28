import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import VariablesEditor from '../components/VariablesEditor';
import OutputsEditor from '../components/OutputsEditor';
import { useTheme } from '../contexts/ThemeContext';
import { useProjectContext } from '../hooks/useProjectContext';
import { projectsAPI } from '../api/client';
import { buildFullHCL } from '../engine/templateEngine';

function findBlocks(hcl, blockType) {
  const out = {};
  const re = new RegExp(`\\b${blockType}\\s+"([^"]+)"\\s*\\{`, 'g');
  let match;
  while ((match = re.exec(hcl))) {
    const name = match[1];
    const open = hcl.indexOf('{', match.index);
    let depth = 0;
    let inString = false;
    let escaped = false;
    let close = open;
    for (let i = open; i < hcl.length; i++) {
      const ch = hcl[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      if (ch === '}') {
        depth--;
        if (depth === 0) { close = i; break; }
      }
    }
    const body = hcl.slice(open + 1, close);
    out[name] = body;
  }
  return out;
}

function parseVariables(hcl) {
  const parsed = {};
  const blocks = findBlocks(hcl, 'variable');
  Object.entries(blocks).forEach(([name, body]) => {
    const typeMatch = body.match(/\btype\s*=\s*(.+)/);
    const descMatch = body.match(/\bdescription\s*=\s*"((?:[^"\\]|\\.)*)"/);
    const defaultMatch = body.match(/\bdefault\s*=\s*(.+)/);
    const sensitiveMatch = body.match(/\bsensitive\s*=\s*true\b/);
    let defaultValue = '';
    if (defaultMatch) {
      const raw = defaultMatch[1].trim();
      if (/^"(.*)"$/.test(raw)) defaultValue = raw.slice(1, -1);
      else if (/^\d+$/.test(raw)) defaultValue = raw;
      else if (/^(true|false)$/.test(raw)) defaultValue = raw;
      else defaultValue = raw;
    }
    parsed[name] = {
      type: typeMatch ? typeMatch[1].trim().replace(/\r|\n/g, '').replace(/^[("']|[)"']$/g, '') : 'string',
      description: descMatch ? descMatch[1].replace(/\\"/g, '"') : '',
      sensitive: !!sensitiveMatch,
      ...(defaultMatch ? { default: defaultValue } : {}),
    };
  });
  return parsed;
}

function parseOutputs(hcl) {
  const parsed = {};
  const blocks = findBlocks(hcl, 'output');
  Object.entries(blocks).forEach(([name, body]) => {
    const valueMatch = body.match(/\bvalue\s*=\s*(.+)/);
    const descMatch = body.match(/\bdescription\s*=\s*"((?:[^"\\]|\\.)*)"/);
    const sensitiveMatch = body.match(/\bsensitive\s*=\s*true\b/);
    parsed[name] = {
      value: valueMatch ? valueMatch[1].trim().replace(/\r?\n.*$/s, '').replace(/,$/, '') : '',
      description: descMatch ? descMatch[1].replace(/\\"/g, '"') : '',
      sensitive: !!sensitiveMatch,
    };
  });
  return parsed;
}

export default function VarsOutputsPage() {
  const { c } = useTheme();
  const nav = useNavigate();
  const context = useProjectContext();
  const [variables, setVariables] = useState({});
  const [outputs, setOutputs] = useState({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!context.hcl) return;
    const parsedVariables = parseVariables(context.hcl);
    const parsedOutputs = parseOutputs(context.hcl);
    setVariables({ ...parsedVariables, ...context.variables });
    setOutputs({ ...parsedOutputs, ...context.outputs });
  }, [context.hcl, context.variables, context.outputs]);

  const save = async () => {
    if (!context.projectId) return;
    setSaving(true);
    setMessage('');
    try {
      const backendConfig = {
        ...(typeof context.project?.backend_config === 'object' ? context.project.backend_config : {}),
        variables,
        outputs,
      };
      const hcl = buildFullHCL(
        context.resources,
        context.project?.aws_region,
        context.project?.environment,
        backendConfig,
        variables,
        outputs,
        context.project?.name
      );
      await projectsAPI.update(context.projectId, { backend_config: backendConfig });
      await projectsAPI.saveResources(context.projectId, context.resources, hcl);
      setMessage('Variables and outputs saved.');
    } catch (e) {
      setMessage(e.response?.data?.error || e.message || 'Could not save variables and outputs.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: c.bg }}>
      <div style={{ height: 44, flexShrink: 0, borderBottom: `1px solid ${c.bd}`, background: c.bg2, display: 'flex', alignItems: 'center', padding: '0 16px', gap: 10 }}>
        <button onClick={() => nav(context.projectId ? `/builder/${context.projectId}` : '/dashboard')} style={{ border: `1px solid ${c.bd}`, background: c.bg, color: c.fg2, borderRadius: 7, padding: '5px 10px', cursor: 'pointer', fontSize: 12 }}>
          ← Back
        </button>
        <div style={{ flex: 1, fontSize: 13, fontWeight: 800, color: c.fg }}>{context.project?.name || 'Terraform Variables & Outputs'}</div>
        <button onClick={save} disabled={saving || context.loading || !!context.error} style={{ border: 'none', borderRadius: 7, background: c.accent, color: '#FFFFFF', padding: '7px 14px', fontSize: 12, fontWeight: 700, cursor: saving ? 'wait' : 'pointer', opacity: saving || context.loading ? 0.6 : 1 }}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {context.loading ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: c.fg3 }}>Loading variables and outputs…</div>
      ) : context.error ? (
        <div style={{ padding: 24, color: '#DC2626' }}>{context.error}</div>
      ) : (
        <div style={{ flex: 1, overflowY: 'auto', padding: 20 }}>
          {message && <div style={{ marginBottom: 12, padding: '9px 12px', borderRadius: 8, border: `1px solid ${c.bd}`, background: c.bg2, color: c.fg2, fontSize: 12 }}>{message}</div>}
          <VariablesEditor variables={variables} onChange={setVariables} />
          <hr style={{ border: 'none', borderTop: `1px solid ${c.bd}`, margin: '20px 0' }} />
          <OutputsEditor outputs={outputs} onChange={setOutputs} />
        </div>
      )}
    </div>
  );
}
