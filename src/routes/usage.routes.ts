import { Router } from "express";
import { getUsage } from "../controllers/usage.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";

const usageRouter = Router();

usageRouter.get(
  "/usage",
  requireAuth,
  requireRole("owner", "member"),
  getUsage,
);

export default usageRouter;
