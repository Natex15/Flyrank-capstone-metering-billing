-- Seed default subscription plans
INSERT INTO plans (
    name,
    monthly_api_limit,
    monthly_token_limit,
    monthly_price_cents,
    stripe_price_id
)
VALUES
    ('Free', 1000, 100000, 0, NULL),
    ('Pro', 10000, 1000000, 1000, 'price_placeholder_pro_monthly')
ON CONFLICT (name) DO NOTHING;

-- Seed demonstration tenants with fixed UUIDs
INSERT INTO tenants (id, name)
VALUES
    ('11111111-1111-4111-8111-111111111111', 'Company A'),
    ('22222222-2222-4222-8222-222222222222', 'Company B')
ON CONFLICT (id) DO NOTHING;

-- Seed initial active Free subscriptions without overwriting existing upgrades
INSERT INTO subscriptions (
    tenant_id,
    plan_id,
    status,
    stripe_sub_id,
    current_period_start,
    current_period_end
)
SELECT
    t.id,
    p.id,
    'active',
    NULL,
    NULL,
    NULL
FROM tenants t
CROSS JOIN plans p
WHERE t.id IN (
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222'
)
  AND p.name = 'Free'
ON CONFLICT (tenant_id) DO NOTHING;
