-- Back office: staff roles and an append-only audit log of every staff action.

-- Roles are granted from the server CLI only (`pnpm --filter @pokertop/api staff …`),
-- never through the web API, so a compromised staff session can't escalate.
CREATE TABLE staff_roles (
  player_id  uuid NOT NULL REFERENCES players(id),
  role       text NOT NULL CHECK (role IN ('support', 'finance', 'admin')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by text NOT NULL,
  PRIMARY KEY (player_id, role)
);

CREATE TABLE admin_audit_log (
  id               bigserial PRIMARY KEY,
  actor_player_id  uuid REFERENCES players(id),           -- NULL for CLI actions
  actor_label      text NOT NULL,                          -- nickname or "cli:<os user>"
  action           text NOT NULL,
  target_player_id uuid REFERENCES players(id),
  reason           text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  details          jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip               text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_target_idx ON admin_audit_log (target_player_id, id DESC);

CREATE TRIGGER admin_audit_log_append_only BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
