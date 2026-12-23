CREATE TABLE tenants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    stripe_customer_id TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    monthly_api_limit INTEGER NOT NULL CHECK (monthly_api_limit >= 0),
    monthly_token_limit INTEGER NOT NULL CHECK (monthly_token_limit >= 0),
    monthly_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (monthly_price_cents >= 0),
    stripe_price_id TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_plans_stripe_price_required
        CHECK (monthly_price_cents = 0 OR stripe_price_id IS NOT NULL)
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE tenants
FROM anon, authenticated;

ALTER TABLE plans ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE plans
FROM anon, authenticated;
