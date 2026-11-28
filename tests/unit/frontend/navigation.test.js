'use strict';

const fs = require('fs');
const path = require('path');

const frontendRoot = path.join(__dirname, '../../../frontend/src');

describe('top-level feature navigation', () => {
  test('Builder keeps only Code and Graph workspace tabs', () => {
    const builder = fs.readFileSync(path.join(frontendRoot, 'pages/Builder.jsx'), 'utf8');
    expect(builder).toContain('label="Code"');
    expect(builder).toContain('label="Graph"');
    expect(builder).not.toMatch(/label=["`][^"`]*AWS Diagram/);
    expect(builder).not.toMatch(/label=["`][^"`]*Vars & Outputs/);
    expect(builder).not.toMatch(/label=["`][^"`]*Learn/);
    expect(builder).not.toMatch(/label=["`][^"`]*Labs & Interview/);
  });

  test('App registers project-aware routes for all moved features', () => {
    const app = fs.readFileSync(path.join(frontendRoot, 'App.jsx'), 'utf8');
    for (const route of [
      '/aws-diagram',
      '/vars-outputs',
      '/learn',
      '/labs',
    ]) {
      expect(app).toContain(`path="${route}"`);
      expect(app).toContain(`path="${route}/:projectId"`);
    }
  });

  test('Navbar exposes moved features and preserves last-project context', () => {
    const navbar = fs.readFileSync(path.join(frontendRoot, 'components/Navbar.jsx'), 'utf8');
    expect(navbar).toContain("projectFeaturePath('/aws-diagram')");
    expect(navbar).toContain("projectFeaturePath('/vars-outputs')");
    expect(navbar).toContain("projectFeaturePath('/learn')");
    expect(navbar).toContain("projectFeaturePath('/labs')");
  });

  test('standalone feature pages use shared project context', () => {
    for (const file of ['AwsArchitecturePage.jsx', 'VarsOutputsPage.jsx', 'LearnPage.jsx', 'LabsPage.jsx']) {
      const content = fs.readFileSync(path.join(frontendRoot, 'pages', file), 'utf8');
      expect(content).toContain('useProjectContext');
    }
  });
});
