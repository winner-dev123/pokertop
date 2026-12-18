-- Email/password accounts with mandatory email verification.

CREATE TABLE accounts (
  player_id         uuid PRIMARY KEY REFERENCES players(id),
  email             text NOT NULL CHECK (email = lower(email) AND char_length(email) <= 254),
  password_hash     text NOT NULL,
  date_of_birth     date NOT NULL,
  country           char(2) NOT NULL,
  email_verified_at timestamptz,
  terms_accepted_at timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_email_uq ON accounts (email);

-- Only a SHA-256 of each token is stored; the raw token exists only in the email.
CREATE TABLE email_verification_tokens (
  token_hash text PRIMARY KEY,
  player_id  uuid NOT NULL REFERENCES players(id),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_verification_player_idx ON email_verification_tokens (player_id);
