-- Play-chip Hold'em + multi-instance realtime.
-- Play chips are free and have no cash value. They live only in play_chip_accounts and
-- poker_tables; nothing here references wallets, wallet_transactions or the Seamless Wallet.

CREATE TABLE play_chip_accounts (
  player_id      uuid PRIMARY KEY REFERENCES players(id),
  balance        bigint NOT NULL CHECK (balance >= 0),
  last_refill_at timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- One row per room. `state` is the engine's PokerTableState (includes the undealt deck, so it is
-- never sent to clients as-is); `meta` holds server scheduling (bot think times, next hand, idle).
CREATE TABLE poker_tables (
  room_id    text PRIMARY KEY,
  state      jsonb NOT NULL,
  meta       jsonb NOT NULL,
  version    bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Who is connected to which room, across all API instances. Rows expire via seen_at heartbeats.
CREATE TABLE realtime_presence (
  room_id   text NOT NULL,
  slot      int NOT NULL CHECK (slot >= 0),
  player_id uuid NOT NULL REFERENCES players(id),
  nickname  text NOT NULL,
  sharing   boolean NOT NULL DEFAULT true,
  conn_id   text NOT NULL,
  seen_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, slot),
  UNIQUE (room_id, player_id)
);
CREATE INDEX realtime_presence_conn ON realtime_presence (conn_id);

-- Mobile camera pairing codes (SHA-256 of the token only; single use).
CREATE TABLE pairing_tokens (
  token_hash text PRIMARY KEY,
  player_id  uuid NOT NULL REFERENCES players(id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX pairing_tokens_player ON pairing_tokens (player_id);
