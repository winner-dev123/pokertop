-- Responsible gaming: stake limits and time-bound self-exclusion / cool-off.

CREATE TABLE rg_stake_limits (
  player_id            uuid NOT NULL REFERENCES players(id),
  currency             char(3) NOT NULL,
  period               text NOT NULL CHECK (period IN ('day', 'week', 'month')),
  -- Active limit in minor units (NULL = no limit).
  amount               bigint CHECK (amount IS NULL OR amount >= 0),
  -- A requested increase/removal waits out a cooling period before applying.
  pending_amount       bigint CHECK (pending_amount IS NULL OR pending_amount >= 0),
  pending_removal      boolean NOT NULL DEFAULT false,
  pending_effective_at timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (player_id, currency, period)
);

CREATE TABLE rg_exclusions (
  id         bigserial PRIMARY KEY,
  player_id  uuid NOT NULL REFERENCES players(id),
  kind       text NOT NULL CHECK (kind IN ('cool_off', 'self_exclusion')),
  starts_at  timestamptz NOT NULL DEFAULT now(),
  -- NULL = indefinite (permanent self-exclusion; lifting requires a support process).
  ends_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX rg_exclusions_player_idx ON rg_exclusions (player_id, ends_at);

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;

-- Exclusions are a safety record: they can be added, never edited or removed by the app.
CREATE TRIGGER rg_exclusions_no_update BEFORE UPDATE OR DELETE ON rg_exclusions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Speeds up rolling-window stake sums.
CREATE INDEX ledger_stake_window_idx ON ledger_entries (player_id, currency, created_at) WHERE kind IN ('GET_CASH', 'ROLLBACK');
