import express, { Router } from "express";
import { postGenerate } from "../controllers/generate.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";

const generateRouter = Router();

generateRouter.post(
  "/generate",
  requireAuth,
  requireRole("owner", "member"),
  express.json(),
  postGenerate,
);

export default generateRouter;
