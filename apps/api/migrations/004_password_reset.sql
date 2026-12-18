-- Password reset + session revocation.

-- Every JWT carries the player's session_epoch; bumping it signs out all existing sessions
-- (used after a password reset). Pre-existing tokens without the claim count as epoch 0.
ALTER TABLE players ADD COLUMN session_epoch integer NOT NULL DEFAULT 0;

ALTER TABLE accounts ADD COLUMN password_changed_at timestamptz;

-- Only a SHA-256 of each token is stored; the raw token exists only in the email.
CREATE TABLE password_reset_tokens (
  token_hash text PRIMARY KEY,
  player_id  uuid NOT NULL REFERENCES players(id),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_player_idx ON password_reset_tokens (player_id);
