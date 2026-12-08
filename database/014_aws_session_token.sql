-- Stores encrypted temporary AWS session tokens for ASIA credentials.
ALTER TABLE user_aws_credentials
  ADD COLUMN IF NOT EXISTS session_token_enc TEXT;

INSERT INTO schema_migrations (version, filename)
VALUES ('014', '014_aws_session_token.sql')
ON CONFLICT (version) DO NOTHING;
