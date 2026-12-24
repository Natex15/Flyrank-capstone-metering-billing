import express from "express";
import { errorMiddleware } from "./middleware/error.middleware.js";
import checkoutRouter from "./routes/checkout.routes.js";
import generateRouter from "./routes/generate.routes.js";
import healthRouter from "./routes/health.routes.js";
import usageRouter from "./routes/usage.routes.js";
import webhookRouter from "./routes/webhook.routes.js";
import { AppError } from "./utils/app-error.js";

const app = express();

app.use(webhookRouter);
app.use(healthRouter);
app.use(generateRouter);
app.use(usageRouter);
app.use(checkoutRouter);

app.use((_req, _res, next) => {
  next(new AppError(404, "NOT_FOUND", "The requested route does not exist."));
});

app.use(errorMiddleware);

export default app;
