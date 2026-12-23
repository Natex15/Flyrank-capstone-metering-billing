export type TenantRole = "owner" | "member";

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: TenantRole;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
