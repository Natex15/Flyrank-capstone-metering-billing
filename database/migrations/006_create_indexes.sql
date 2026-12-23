CREATE INDEX idx_usage_events_tenant_created_at
ON usage_events (tenant_id, created_at);

CREATE INDEX idx_subscriptions_plan_id
ON subscriptions (plan_id);

CREATE INDEX idx_webhook_events_tenant_id
ON webhook_events (tenant_id);

CREATE INDEX idx_webhook_events_retry_queue
ON webhook_events (status, next_attempt_at)
WHERE status IN ('pending', 'failed') AND attempts < 3;

CREATE INDEX idx_tenant_memberships_tenant_id
ON tenant_memberships (tenant_id);
