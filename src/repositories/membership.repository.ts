import { pool } from "../config/database.js";
import type { TenantRole } from "../types/express.d.js";

export interface TenantMembership {
  userId: string;
  tenantId: string;
  role: TenantRole;
}

interface MembershipRow {
  user_id: string;
  tenant_id: string;
  role: TenantRole;
}

export async function findMembershipByUserId(
  userId: string,
): Promise<TenantMembership | null> {
  const result = await pool.query<MembershipRow>(
    `SELECT
        user_id,
        tenant_id,
        role
    FROM tenant_memberships
    WHERE user_id = $1;`,
    [userId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    userId: row.user_id,
    tenantId: row.tenant_id,
    role: row.role,
  };
}
