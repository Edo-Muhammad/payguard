// The seller's routes, as an Express router: one free route (/health) and one paid route (POST /paid). Kept apart
// from server.mjs so the tests can run them against a stand-in facilitator, without a network.
// server.mjs creates the Express app and mounts this router. Not named app.mjs or index.mjs: hosts such as Vercel
// take app.*, index.* and server.* (also under src/) as the entrypoint, and the entrypoint must import express.
//
// The paid route is PayGuard: it reads another seller's x402 offer and says whether to pay it (src/guard.mjs).
// It answers 400 to a request it cannot inspect, such as a body without `offer`. The payment middleware has verified the payment by then, and it
// does not settle it because the answer is 400 or above: that is the request wasit.config.json declares invalid
// (its `reject` case), which Wasit's check X402-11 sends to prove that a refused request is not charged.
// Note: @x402/express settles every answer below 400, redirects included. Refuse with 4xx or 5xx only.
import express from "express";
import { paymentMiddlewareFromConfig } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { BadRequest, inspect } from "./guard.mjs";

export const PRICE = "$0.01"; // keep it low: on mainnet the run pays it with your own funds
export const LIFETIME_SECONDS = 60; // how long a signed payment stays valid (maxTimeoutSeconds); X402-11 needs 30 to 300
export const ROUTE = "/paid";

export function createRoutes({ facilitatorClient, network, payTo }) {
  const router = express.Router();

  // Free: Wasit waits for this address before a run (service.ready in wasit.config.json).
  router.get("/health", (_req, res) => res.json({ ok: true, network }));

  router.use(
    paymentMiddlewareFromConfig(
      {
        [`POST ${ROUTE}`]: {
          accepts: { scheme: "exact", price: PRICE, network, payTo, maxTimeoutSeconds: LIFETIME_SECONDS },
        },
      },
      facilitatorClient,
      [{ network, server: new ExactStellarScheme() }],
    ),
  );

  // Paid. "do_not_pay" is a useful answer, so it is a 200 and it is charged; a request that cannot be inspected is not.
  router.post(ROUTE, express.json({ limit: "16kb" }), (req, res) => {
    try {
      return res.json(inspect(req.body));
    } catch (error) {
      if (error instanceof BadRequest) return res.status(400).json({ error: error.message });
      throw error;
    }
  });

  // A body that is not JSON, or too large, gets a short JSON error (no stack trace). An error answer is never settled.
  router.use((error, _req, res, _next) => {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
    res.status(status).json({ error: status === 500 ? "internal error" : "bad request" });
  });

  return router;
}
