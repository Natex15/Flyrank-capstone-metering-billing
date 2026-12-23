import { z } from "zod";
import {
  emptyQuerySchema,
  formatZodValidationDetails,
  idempotencyKeySchema,
} from "./generate.schema.js";

export const checkoutSchema = z.strictObject({
  plan: z.literal("Pro"),
});

export type CheckoutInput = z.infer<typeof checkoutSchema>;

export { emptyQuerySchema, formatZodValidationDetails, idempotencyKeySchema };
