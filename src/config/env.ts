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

const envSchema = z.object({
  PORT: portSchema,
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: postgresUrlSchema,
  SUPABASE_URL: httpsUrlSchema,
  SUPABASE_PUBLISHABLE_KEY: z
    .string()
    .trim()
    .min(1, "SUPABASE_PUBLISHABLE_KEY must be a non-empty string"),
  DATABASE_SSL_CA_PATH: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().trim().min(1).optional(),
  ),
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
