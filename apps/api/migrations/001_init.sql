-- PokerTop initial schema.
-- Money columns are BIGINT minor units. Never FLOAT/NUMERIC-with-scale for balances.

CREATE TABLE players (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nickname         text NOT NULL CHECK (char_length(nickname) BETWEEN 3 AND 20),
  default_currency char(3) NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'self_excluded', 'closed')),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wallets (
  player_id  uuid NOT NULL REFERENCES players(id),
  currency   char(3) NOT NULL,
  balance    bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (player_id, currency)
);

-- Immutable, append-only financial ledger. `amount` is the signed delta applied
-- to the wallet; `balance_after` is the wallet balance after applying it.
CREATE TABLE ledger_entries (
  id               bigserial PRIMARY KEY,
  player_id        uuid NOT NULL,
  currency         char(3) NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('DEV_SEED', 'DEPOSIT', 'WITHDRAWAL', 'GET_CASH', 'RETURN_CASH', 'ROLLBACK', 'ADJUSTMENT')),
  amount           bigint NOT NULL,
  balance_after    bigint NOT NULL CHECK (balance_after >= 0),
  provider         text,
  provider_tx_id   text,
  reference_tx_id  text,
  payload_hash     text,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (player_id, currency) REFERENCES wallets (player_id, currency),
  CHECK (provider_tx_id IS NULL OR provider IS NOT NULL),
  CHECK (kind <> 'ROLLBACK' OR reference_tx_id IS NOT NULL)
);

-- Each provider transaction id is applied at most once (idempotency backstop).
CREATE UNIQUE INDEX ledger_provider_tx_uq ON ledger_entries (provider, provider_tx_id) WHERE provider_tx_id IS NOT NULL;
-- A given transaction can be reversed at most once.
CREATE UNIQUE INDEX ledger_single_rollback_uq ON ledger_entries (provider, reference_tx_id) WHERE kind = 'ROLLBACK';
CREATE INDEX ledger_player_idx ON ledger_entries (player_id, currency, id DESC);

CREATE FUNCTION ledger_is_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only';
END $$;

CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_is_immutable();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_is_immutable();

CREATE TABLE avatars (
  player_id  uuid PRIMARY KEY REFERENCES players(id),
  config     jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
