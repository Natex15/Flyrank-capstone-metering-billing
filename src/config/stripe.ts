import Stripe from "stripe";
import { env } from "./env.js";

class BlockedTestStripeHttpClient extends Stripe.HttpClient {
  override getClientName(): string {
    return "blocked-test-http-client";
  }

  override async makeRequest(): Promise<Stripe.HttpClientResponse> {
    throw new Error(
      "Live Stripe API requests are blocked during automated tests. Mock the Stripe SDK method instead.",
    );
  }
}

export const stripe =
  env.NODE_ENV === "test"
    ? new Stripe(env.STRIPE_SECRET_KEY, {
        httpClient: new BlockedTestStripeHttpClient(),
        maxNetworkRetries: 0,
      })
    : new Stripe(env.STRIPE_SECRET_KEY);
