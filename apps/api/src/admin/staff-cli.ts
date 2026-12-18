/**
 * Staff role management — deliberately CLI-only (needs server + database access).
 *
 *   pnpm --filter @pokertop/api staff list
 *   pnpm --filter @pokertop/api staff grant  <email> <support|finance|admin> ["reason"]
 *   pnpm --filter @pokertop/api staff revoke <email> <support|finance|admin> ["reason"]
 *
 * Every change is audited.
 */
import { userInfo } from "node:os";
import pg from "pg";
import { migrate } from "../db/database.js";
import { isStaffRole, STAFF_ROLES } from "./staff.js";

try {
  process.loadEnvFile?.(new URL("../../.env", import.meta.url));
} catch {
  /* .env is optional */
}

const [cmd, rawEmail, role, ...reasonParts] = process.argv.slice(2);
const usage = `usage: staff list | staff grant|revoke <email> <${STAFF_ROLES.join("|")}> ["reason"]`;
const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL is required");

const pool = new pg.Pool({ connectionString: url });
const actor = `cli:${safeUser()}`;
try {
  await migrate(pool);
  if (cmd === "list") {
    const r = await pool.query<{ email: string | null; nickname: string; role: string; granted_at: Date; granted_by: string }>(
      `SELECT a.email, p.nickname, s.role, s.granted_at, s.granted_by
         FROM staff_roles s JOIN players p ON p.id = s.player_id LEFT JOIN accounts a ON a.player_id = s.player_id
        ORDER BY a.email, s.role`,
    );
    if (!r.rowCount) console.log("No staff roles granted.");
    for (const x of r.rows) console.log(`${x.email ?? "(no email)"}\t${x.nickname}\t${x.role}\t${x.granted_at.toISOString()}\t${x.granted_by}`);
  } else if (cmd === "grant" || cmd === "revoke") {
    const email = rawEmail?.trim().toLowerCase();
    if (!email || !isStaffRole(role)) fail(usage);
    const reason = reasonParts.join(" ").trim() || `${cmd} via CLI`;
    const acc = (await pool.query<{ player_id: string }>("SELECT player_id FROM accounts WHERE email = $1", [email])).rows[0];
    if (!acc) fail(`No account with email ${email}`);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const changed = cmd === "grant"
        ? await client.query(
          "INSERT INTO staff_roles (player_id, role, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
          [acc.player_id, role, actor],
        )
        : await client.query("DELETE FROM staff_roles WHERE player_id = $1 AND role = $2", [acc.player_id, role]);
      if (changed.rowCount) {
        await client.query(
          `INSERT INTO admin_audit_log (actor_player_id, actor_label, action, target_player_id, reason, details)
           VALUES (NULL, $1, $2, $3, $4, $5)`,
          [actor, `staff.role.${cmd}`, acc.player_id, reason.slice(0, 500), JSON.stringify({ role })],
        );
      }
      await client.query("COMMIT");
      console.log(changed.rowCount ? `${cmd === "grant" ? "Granted" : "Revoked"} ${role} for ${email}` : `No change (${email} ${cmd === "grant" ? "already has" : "doesn't have"} ${role})`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } else {
    fail(usage);
  }
} finally {
  await pool.end();
}

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function safeUser(): string {
  try {
    return userInfo().username;
  } catch {
    return "unknown";
  }
}
