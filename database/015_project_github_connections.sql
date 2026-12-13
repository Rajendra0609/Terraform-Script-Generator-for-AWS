-- 015_project_github_connections.sql
-- Optional project-level GitHub PAT managed by the project owner or a system admin.
-- Per-user github_connections remains as a fallback for project collaborators.
CREATE TABLE IF NOT EXISTS github_project_connections (
  project_id      UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  encrypted_token TEXT NOT NULL,
  login           VARCHAR(255) NOT NULL,
  scopes          TEXT,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMP NOT NULL DEFAULT NOW()
);

INSERT INTO schema_migrations (version, filename)
VALUES ('015', '015_project_github_connections.sql')
ON CONFLICT (version) DO NOTHING;
