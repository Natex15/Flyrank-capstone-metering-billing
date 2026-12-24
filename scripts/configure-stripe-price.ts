import { pool } from "../src/config/database.js";
import { env } from "../src/config/env.js";
import { stripe } from "../src/config/stripe.js";
import { logScriptError, SafeScriptError } from "../src/utils/safe-logger.js";

interface UpdatedPlanRow {
  id: string;
  name: string;
  stripe_price_id: string;
}

async function configureStripePrice(): Promise<void> {
  try {
    const price = await stripe.prices.retrieve(env.STRIPE_PRO_PRICE_ID);

    if (price.livemode) {
      throw new SafeScriptError(
        "INVALID_STRIPE_PRICE_MODE",
        "Configured STRIPE_PRO_PRICE_ID is a live-mode price; test mode is required.",
      );
    }

    if (!price.active) {
      throw new SafeScriptError(
        "INACTIVE_STRIPE_PRICE",
        "Configured Stripe Pro price is not active.",
      );
    }

    if (price.currency.toLowerCase() !== "usd") {
      throw new SafeScriptError(
        "INVALID_STRIPE_PRICE_CURRENCY",
        `Configured Stripe Pro price currency must be usd (received ${price.currency}).`,
      );
    }

    if (
      price.type !== "recurring" ||
      price.recurring?.interval !== "month" ||
      price.recurring?.interval_count !== 1
    ) {
      throw new SafeScriptError(
        "INVALID_STRIPE_PRICE_INTERVAL",
        "Configured Stripe Pro price must be a monthly recurring price (interval=month, interval_count=1).",
      );
    }

    if (price.unit_amount !== 1000) {
      throw new SafeScriptError(
        "INVALID_STRIPE_PRICE_AMOUNT",
        `Configured Stripe Pro price unit_amount must equal 1000 cents (received ${String(price.unit_amount)}).`,
      );
    }

    const result = await pool.query<UpdatedPlanRow>(
      `UPDATE plans
       SET stripe_price_id = $1
       WHERE name = 'Pro'
       RETURNING id, name, stripe_price_id;`,
      [price.id],
    );

    const updated = result.rows[0];
    if (!updated) {
      throw new SafeScriptError(
        "PRO_PLAN_NOT_FOUND",
        "Pro plan row not found in plans table. Run database seeds first.",
      );
    }

    console.log(
      `Updated ${updated.name} plan (${updated.id}) with verified Stripe test price ${updated.stripe_price_id}.`,
    );
  } catch (error) {
    logScriptError("db_stripe_price", "configure_stripe_price", error);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await configureStripePrice();
