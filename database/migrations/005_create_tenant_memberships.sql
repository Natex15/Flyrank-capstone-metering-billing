CREATE TABLE tenant_memberships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
    role TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_tenant_memberships_role
        CHECK (role IN ('owner', 'member'))
);

ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE tenant_memberships
FROM anon, authenticated;
