-- Production execution, concurrency, and observability controls.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_hcl TEXT NOT NULL DEFAULT '';

ALTER TABLE execution_jobs
  ADD COLUMN IF NOT EXISTS plan_key TEXT,
  ADD COLUMN IF NOT EXISTS plan_hash TEXT,
  ADD COLUMN IF NOT EXISTS plan_job_id UUID REFERENCES execution_jobs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS correlation_id TEXT,
  ADD COLUMN IF NOT EXISTS apply_state TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_execution_jobs_idempotency
  ON execution_jobs(project_id, type, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_execution_jobs_active_apply
  ON execution_jobs(project_id, status)
  WHERE type = 'apply';

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS correlation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_audit_logs_correlation
  ON audit_logs(correlation_id)
  WHERE correlation_id IS NOT NULL;

INSERT INTO schema_migrations (version, filename)
VALUES ('016', '016_production_controls.sql')
ON CONFLICT (version) DO NOTHING;

