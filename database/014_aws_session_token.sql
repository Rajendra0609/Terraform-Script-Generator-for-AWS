-- Stores encrypted temporary AWS session tokens for ASIA credentials.
ALTER TABLE user_aws_credentials
  ADD COLUMN IF NOT EXISTS session_token_enc TEXT;
