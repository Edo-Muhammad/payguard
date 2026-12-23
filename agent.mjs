// A small buyer agent, testnet only: before it would pay a seller, it pays PayGuard to look at the seller's offer.
//
//   node agent.mjs <seller url> [budget in USD]
//
// It pays PayGuard and nobody else: the seller's own offer is inspected, never paid. The payer's key is read from
// STELLAR_PRIVATE_KEY (a testnet key made only for testing) and is never printed.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { inspect } from "./src/guard.mjs";

const NETWORK = "stellar:testnet";
const GUARD_MAX_USD = 0.01;

const post = (url, body, headers = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });

/** Ask without paying, and return the raw offer of the 402. */
async function askForOffer(url, body) {
  const response = await post(url, body);
  const offer = response.headers.get("payment-required");
  if (response.status !== 402 || !offer) throw new Error(`${url} answered ${response.status} without an x402 offer`);
  return { offer, getHeader: (name) => response.headers.get(name) };
}

/** Why a paid request was refused: a failed settlement or verification says so in a header, a bad request in the body. */
async function reasonOf(response) {
  const settlement = response.headers.get("payment-response");
  if (settlement) return `settlement failed: ${decodePaymentResponseHeader(settlement).errorReason}`;
  const refusal = response.headers.get("payment-required");
  if (refusal) return `payment refused: ${decodePaymentRequiredHeader(refusal).error}`;
  return (await response.text()).slice(0, 200);
}

/** `http` is an x402HTTPClient that can sign; `guard` is { url, payTo }. Returns PayGuard's answer and the payment. */
export async function askPayGuard({ http, guard, sellerUrl, budgetUsd }) {
  const seller = await askForOffer(sellerUrl, {});
  const question = { offer: seller.offer, budgetUsd, network: NETWORK, requestedUrl: sellerUrl };

  // PayGuard is a seller too: its own offer goes through the same rules, here and for free, before the key signs.
  const own = await askForOffer(guard.url, question);
  const check = inspect({
    offer: own.offer,
    budgetUsd: GUARD_MAX_USD,
    network: NETWORK,
    expectedPayTo: guard.payTo,
    requestedUrl: guard.url,
  });
  if (check.verdict !== "pay") throw new Error(`PayGuard's own offer is not good to pay: ${JSON.stringify(check)}`);

  const payment = await http.createPaymentPayload(http.getPaymentRequiredResponse(own.getHeader));
  const response = await post(guard.url, question, http.encodePaymentSignatureHeader(payment));
  if (!response.ok) throw new Error(`PayGuard answered ${response.status}: ${await reasonOf(response)}`);
  const settled = http.getPaymentSettleResponse((name) => response.headers.get(name));
  return { answer: await response.json(), transaction: settled.transaction };
}

async function main([sellerUrl, budget = "0.05"]) {
  const key = process.env.STELLAR_PRIVATE_KEY;
  if (!sellerUrl || !key) {
    throw new Error("usage: STELLAR_PRIVATE_KEY=<testnet payer, in your shell> node agent.mjs <seller url> [budget in USD]");
  }
  const { testnet } = JSON.parse(fs.readFileSync(new URL("./wasit.config.json", import.meta.url), "utf8")).environments;
  const client = new x402Client().register(NETWORK, new ExactStellarScheme(createEd25519Signer(key, NETWORK)));
  const { answer, transaction } = await askPayGuard({
    http: new x402HTTPClient(client),
    guard: { url: process.env.PAYGUARD_URL ?? `${testnet.baseUrl}/paid`, payTo: testnet.pinned.payTo },
    sellerUrl,
    budgetUsd: Number(budget),
  });
  console.log(`paid PayGuard: https://stellar.expert/explorer/testnet/tx/${transaction}`);
  console.log(JSON.stringify(answer, null, 2));
  console.log(answer.verdict === "pay" ? "decision: I would pay this seller." : `decision: I stop here (${answer.verdict}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`agent: ${error.message}`);
    process.exit(1);
  });
}
