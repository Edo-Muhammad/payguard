// The buyer agent against a real PayGuard route, with a stand-in facilitator and a stand-in signer. Offline.
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import express from "express";
import { askPayGuard } from "../agent.mjs";
import { createRoutes } from "../src/routes.mjs";

const network = "stellar:testnet";

async function withServices(run, facilitator = {}) {
  const payTo = Keypair.random().publicKey();
  const calls = { signed: 0, settled: 0 };
  const facilitatorClient = {
    getSupported: async () => ({
      kinds: [{ x402Version: 2, scheme: "exact", network, extra: { areFeesSponsored: true } }],
      extensions: [],
      signers: {},
    }),
    verify: async () => ({ isValid: true, payer: payTo }),
    settle: async () => {
      calls.settled += 1;
      return { success: true, transaction: "stand-in-transaction", network, payer: payTo };
    },
    ...facilitator,
  };
  // The real client scheme, so the x402 client's own spend limits apply; only the signing, which needs an RPC, is replaced.
  const signer = new ExactStellarScheme(createEd25519Signer(Keypair.random().secret(), network));
  signer.createPaymentPayload = async (x402Version) => {
    calls.signed += 1;
    return { x402Version, payload: { transaction: "AAAA" } };
  };
  // One server plays both: PayGuard, and the seller the agent asks about.
  const server = express().use(createRoutes({ facilitatorClient, network, payTo })).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/paid`;
  try {
    await run({ http: new x402HTTPClient(new x402Client().register(network, signer)), url, payTo, calls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("the agent pays PayGuard once and gets the verdict on the seller's offer", async () => {
  await withServices(async ({ http, url, payTo, calls }) => {
    const good = await askPayGuard({ http, guard: { url, payTo }, sellerUrl: url, budgetUsd: 0.05 });
    assert.equal(good.answer.verdict, "pay");
    assert.equal(good.transaction, "stand-in-transaction");
    assert.deepEqual(calls, { signed: 1, settled: 1 });
    const dear = await askPayGuard({ http, guard: { url, payTo }, sellerUrl: url, budgetUsd: 0.001 });
    assert.equal(dear.answer.verdict, "do_not_pay");
  });
});

test("the agent signs nothing when PayGuard's address is not the pinned one", async () => {
  await withServices(async ({ http, url, calls }) => {
    const guard = { url, payTo: Keypair.random().publicKey() };
    await assert.rejects(askPayGuard({ http, guard, sellerUrl: url, budgetUsd: 0.05 }), /pay_to_changed/);
    assert.deepEqual(calls, { signed: 0, settled: 0 });
  });
});

test("a refused payment says why", async () => {
  const ask = ({ http, url, payTo }) => askPayGuard({ http, guard: { url, payTo }, sellerUrl: url, budgetUsd: 0.05 });
  await withServices((s) => assert.rejects(ask(s), /402: payment refused: no_funds/), {
    verify: async () => ({ isValid: false, invalidReason: "no_funds" }),
  });
  await withServices((s) => assert.rejects(ask(s), /402: settlement failed: busy/), {
    settle: async () => ({ success: false, errorReason: "busy", transaction: "", network }),
  });
});
