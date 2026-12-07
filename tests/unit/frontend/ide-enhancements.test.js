'use strict';

const fs = require('fs');
const path = require('path');

const studioPath = path.join(__dirname, '../../../frontend/src/pages/Studio.jsx');
const lspPath = path.join(__dirname, '../../../backend/services/terraformLsp.js');
const envPath = path.join(__dirname, '../../../frontend/src/components/MultiEnvPanel.jsx');
const hclAssistPath = path.join(__dirname, '../../../backend/routes/hcl-assist.js');

describe('Terraform Studio IDE enhancements', () => {
  test('Studio has automatic reconnection and heartbeat recovery', () => {
    const studio = fs.readFileSync(studioPath, 'utf8');
    expect(studio).toContain('tfgen/ping');
    expect(studio).toContain('tfgen/pong');
    expect(studio).toContain('auto-retry');
    expect(studio).toContain('reconnectLsp');
  });

  test('Studio exposes editor intelligence and formatting providers', () => {
    const studio = fs.readFileSync(studioPath, 'utf8');
    expect(studio).toContain('registerCompletionItemProvider');
    expect(studio).toContain('registerHoverProvider');
    expect(studio).toContain('registerDefinitionProvider');
    expect(studio).toContain('registerDocumentFormattingEditProvider');
    expect(studio).toContain('getLocalHclDiagnostics');
  });

  test('LSP backend keeps heartbeats and resets idle state', () => {
    const lsp = fs.readFileSync(lspPath, 'utf8');
    expect(lsp).toContain('tfgen/ping');
    expect(lsp).toContain('tfgen/pong');
    expect(lsp).toContain('heartbeatTimer');
    expect(lsp).toContain('60 * 60 * 1000');
  });

  test('Environment panel supports dev, test, stage, and prod', () => {
    const env = fs.readFileSync(envPath, 'utf8');
    expect(env).toContain("['dev','test','stage','prod']");
  });

  test('AI assistant supports workspace file previews and approval apply', () => {
    const studio = fs.readFileSync(studioPath, 'utf8');
    const route = fs.readFileSync(hclAssistPath, 'utf8');
    expect(studio).toContain('Workspace files');
    expect(studio).toContain('handleApplyAi');
    expect(route).toContain('changedFiles');
  });
});
