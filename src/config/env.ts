import "dotenv/config";
import { z } from "zod";

const portSchema = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.coerce.number().int().min(1).max(65535).default(3000),
);

const postgresUrlSchema = z
  .string()
  .trim()
  .min(1, "DATABASE_URL is required")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        (parsed.protocol === "postgresql:" || parsed.protocol === "postgres:") &&
        Boolean(parsed.hostname)
      );
    } catch {
      return false;
    }
  }, "DATABASE_URL must be a valid PostgreSQL connection URL");

const httpsUrlSchema = z
  .string()
  .trim()
  .min(1, "SUPABASE_URL is required")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }, "SUPABASE_URL must be a valid HTTPS URL");

const createHttpUrlSchema = (variableName: string) =>
  z
    .string()
    .trim()
    .min(1, `${variableName} is required`)
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          Boolean(parsed.hostname)
        );
      } catch {
        return false;
      }
    }, `${variableName} must be a valid HTTP or HTTPS URL`);

const stripeSecretKeySchema = z
  .string()
  .trim()
  .refine(
    (value) => value.startsWith("sk_test_") && value.length > "sk_test_".length,
    "STRIPE_SECRET_KEY must be a Stripe test-mode secret key starting with sk_test_",
  );

const stripeProPriceIdSchema = z
  .string()
  .trim()
  .refine(
    (value) => value.startsWith("price_") && value.length > "price_".length,
    "STRIPE_PRO_PRICE_ID must be a Stripe price ID starting with price_",
  );

const stripeWebhookSecretSchema = z
  .string()
  .trim()
  .refine(
    (value) => value.startsWith("whsec_") && value.length > "whsec_".length,
    "STRIPE_WEBHOOK_SECRET must be a Stripe webhook signing secret starting with whsec_",
  );

const optionalPostgresUrlSchema = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === "postgresql:" ||
            parsed.protocol === "postgres:") &&
          Boolean(parsed.hostname)
        );
      } catch {
        return false;
      }
    }, "TEST_DATABASE_URL must be a valid PostgreSQL connection URL")
    .optional(),
);

const envSchema = z.object({
  PORT: portSchema,
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: postgresUrlSchema,
  TEST_DATABASE_URL: optionalPostgresUrlSchema,
  SUPABASE_URL: httpsUrlSchema,
  SUPABASE_PUBLISHABLE_KEY: z
    .string()
    .trim()
    .min(1, "SUPABASE_PUBLISHABLE_KEY must be a non-empty string"),
  DATABASE_SSL_CA_PATH: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().trim().min(1).optional(),
  ),
  STRIPE_SECRET_KEY: stripeSecretKeySchema,
  STRIPE_WEBHOOK_SECRET: stripeWebhookSecretSchema,
  STRIPE_PRO_PRICE_ID: stripeProPriceIdSchema,
  CHECKOUT_SUCCESS_URL: createHttpUrlSchema("CHECKOUT_SUCCESS_URL"),
  CHECKOUT_CANCEL_URL: createHttpUrlSchema("CHECKOUT_CANCEL_URL"),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  const details = parsedEnv.error.issues
    .map((issue) => {
      const key = issue.path.length > 0 ? issue.path.join(".") : "environment";
      return `- ${key}: ${issue.message}`;
    })
    .join("\n");

  throw new Error(`Invalid environment configuration:\n${details}`);
}

export const env = parsedEnv.data;
export type Env = z.infer<typeof envSchema>;
