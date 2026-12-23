CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_tenants_updated_at
BEFORE UPDATE ON tenants
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_plans_updated_at
BEFORE UPDATE ON plans
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trg_subscriptions_updated_at
BEFORE UPDATE ON subscriptions
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION validate_paid_subscription()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_monthly_price_cents INTEGER;
BEGIN
    SELECT monthly_price_cents
    INTO v_monthly_price_cents
    FROM plans
    WHERE id = NEW.plan_id;

    IF v_monthly_price_cents > 0 THEN
        IF NEW.stripe_sub_id IS NULL
           OR NEW.current_period_start IS NULL
           OR NEW.current_period_end IS NULL THEN
            RAISE EXCEPTION
                'Paid subscriptions must specify stripe_sub_id, current_period_start, and current_period_end'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_subscriptions_stripe_sub_required
BEFORE INSERT OR UPDATE ON subscriptions
FOR EACH ROW
EXECUTE FUNCTION validate_paid_subscription();

CREATE OR REPLACE FUNCTION prevent_plan_classification_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF (OLD.monthly_price_cents = 0) <> (NEW.monthly_price_cents = 0) THEN
        RAISE EXCEPTION
            'Plan cannot change between free and paid classifications after creation'
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_plans_prevent_classification_change
BEFORE UPDATE ON plans
FOR EACH ROW
EXECUTE FUNCTION prevent_plan_classification_change();
