import { Router } from "express";
import { getHealth, getReady } from "../controllers/health.controller.js";

const healthRouter = Router();

healthRouter.get("/health", getHealth);
healthRouter.get("/ready", getReady);

export default healthRouter;
