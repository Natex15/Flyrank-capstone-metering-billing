import { z } from "zod";

const tokenQuantity = z.number().int().min(0).max(2147483647);

export const generateSchema = z
  .strictObject({
    inputTokens: tokenQuantity,
    cachedInputTokens: tokenQuantity,
    outputTokens: tokenQuantity,
    reasoningTokens: tokenQuantity,
  })
  .superRefine((data, ctx) => {
    if (data.cachedInputTokens > data.inputTokens) {
      ctx.addIssue({
        code: "custom",
        path: ["cachedInputTokens"],
        message: "cachedInputTokens must be between 0 and inputTokens.",
      });
    }

    if (data.reasoningTokens > data.outputTokens) {
      ctx.addIssue({
        code: "custom",
        path: ["reasoningTokens"],
        message: "reasoningTokens must be between 0 and outputTokens.",
      });
    }
  });

export const idempotencyKeySchema = z
  .string({
    error: "Idempotency-Key header is required.",
  })
  .min(1, "Idempotency-Key header must not be empty.")
  .max(128, "Idempotency-Key header must be at most 128 characters.")
  .regex(/^\S+$/, "Idempotency-Key header must not contain whitespace.");

export const emptyQuerySchema = z.strictObject({});

export type GenerateInput = z.infer<typeof generateSchema>;

export function formatZodValidationDetails(
  error: z.ZodError,
  fallbackField = "body",
): Record<string, string> {
  const issue = error.issues[0];
  if (!issue) {
    return {
      field: fallbackField,
      reason: "Invalid request input.",
    };
  }

  if (issue.code === "unrecognized_keys" && issue.keys.length > 0) {
    const firstKey = issue.keys[0] ?? fallbackField;
    return {
      field: firstKey,
      reason: `Unexpected field "${firstKey}" is not allowed.`,
    };
  }

  const field =
    issue.path.length > 0 ? issue.path.map(String).join(".") : fallbackField;

  return {
    field,
    reason: issue.message,
  };
}
