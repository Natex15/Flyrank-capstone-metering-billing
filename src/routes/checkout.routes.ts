import express, { Router } from "express";
import {
  getCheckoutCancel,
  getCheckoutSuccess,
  postCheckout,
} from "../controllers/checkout.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireRole } from "../middleware/role.middleware.js";

const checkoutRouter = Router();

checkoutRouter.post(
  "/checkout",
  requireAuth,
  requireRole("owner"),
  express.json(),
  postCheckout,
);

checkoutRouter.get("/checkout/success", getCheckoutSuccess);
checkoutRouter.get("/checkout/cancel", getCheckoutCancel);

export default checkoutRouter;
