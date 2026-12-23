// PayGuard's rules, one offer at a time. Each case changes one thing in an offer that is good to pay.
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { BadRequest, USDC, inspect } from "../src/guard.mjs";

const payTo = Keypair.random().publicKey();
const option = (changes = {}) => ({
  scheme: "exact",
  network: "stellar:testnet",
  asset: USDC["stellar:testnet"],
  amount: "100000",
  payTo,
  maxTimeoutSeconds: 60,
  extra: { areFeesSponsored: true },
  ...changes,
});
const offer = (accepts = [option()], changes = {}) => ({
  x402Version: 2,
  resource: { url: "https://seller.example/report" },
  accepts,
  ...changes,
});
const codes = (result) => [...result.findings, ...result.options.flatMap((o) => o.findings)].map((f) => f.code);

test("a good offer: pay, with its price in USDC", () => {
  const result = inspect({ offer: offer(), budgetUsd: 0.01, network: "stellar:testnet", expectedPayTo: payTo });
  assert.equal(result.verdict, "pay");
  assert.equal(result.recommendedOption, 0);
  assert.equal(result.options[0].amountUsd, "0.01");
  assert.deepEqual(codes(result), []);
});

test("the raw PAYMENT-REQUIRED header gives the same answer as the JSON", () => {
  const header = Buffer.from(JSON.stringify(offer())).toString("base64");
  assert.deepEqual(inspect({ offer: header, budgetUsd: 1 }), inspect({ offer: offer(), budgetUsd: 1 }));
});

const blocked = [
  ["over_budget", { amount: "100001" }],
  ["invalid_amount", { amount: "0" }],
  ["invalid_amount", { amount: "0.01" }],
  ["invalid_amount", { amount: 100000 }],
  ["asset_of_other_network", { asset: USDC["stellar:pubnet"] }],
  ["unknown_asset", { asset: StrKey.encodeContract(Buffer.alloc(32, 7)) }],
  ["invalid_pay_to", { payTo: `${payTo.slice(0, -1)}${payTo.endsWith("A") ? "B" : "A"}` }],
  ["burn_address", { payTo: StrKey.encodeEd25519PublicKey(Buffer.alloc(32)) }],
  ["unsupported_scheme", { scheme: "upto" }],
  ["unsupported_network", { network: "eip155:8453" }],
  ["unsupported_network", { network: "constructor" }],
  ["invalid_lifetime", { maxTimeoutSeconds: 0 }],
];
for (const [code, changes] of blocked) {
  test(`${code} (${JSON.stringify(changes).slice(0, 50)}): do not pay`, () => {
    const result = inspect({ offer: offer([option(changes)]), budgetUsd: 0.01 });
    assert.equal(result.verdict, "do_not_pay");
    assert.equal(result.recommendedOption, null);
    assert.deepEqual(codes(result), [code]);
  });
}

test("a payTo, a network or a host other than the expected one: do not pay", () => {
  const other = Keypair.random().publicKey();
  assert.deepEqual(codes(inspect({ offer: offer(), budgetUsd: 1, expectedPayTo: other })), ["pay_to_changed"]);
  assert.deepEqual(codes(inspect({ offer: offer(), budgetUsd: 1, network: "stellar:pubnet" })), ["wrong_network"]);
  const mismatch = inspect({ offer: offer(), budgetUsd: 1, requestedUrl: "https://other.example/report" });
  assert.deepEqual([mismatch.verdict, ...codes(mismatch)], ["do_not_pay", "resource_mismatch"]);
});

test("x402 v1: do not pay", () => {
  assert.deepEqual(codes(inspect({ offer: offer(undefined, { x402Version: 1 }), budgetUsd: 1 })), ["unsupported_version"]);
});

test("things that are odd but not wrong: caution", () => {
  for (const [code, given] of [
    ["long_lifetime", offer([option({ maxTimeoutSeconds: 3600 })])],
    ["fees_not_sponsored", offer([option({ extra: undefined })])],
    ["no_resource", offer(undefined, { resource: undefined })],
    ["not_https", offer(undefined, { resource: { url: "http://seller.example/report" } })],
  ]) {
    const result = inspect({ offer: given, budgetUsd: 1 });
    assert.deepEqual([result.verdict, ...codes(result)], ["caution", code]);
  }
});

test("a seller on this machine may use http", () => {
  assert.equal(inspect({ offer: offer(undefined, { resource: { url: "http://127.0.0.1:4413/paid" } }), budgetUsd: 1 }).verdict, "pay");
});

test("several options: the cheapest of the best ones is recommended", () => {
  const accepts = [
    option({ amount: "300000" }),
    option({ amount: "1", payTo: "nobody" }),
    option({ amount: "50000", maxTimeoutSeconds: 3600 }),
    option({ amount: "200000" }),
  ];
  const result = inspect({ offer: offer(accepts), budgetUsd: 1 });
  assert.equal(result.verdict, "pay");
  assert.equal(result.recommendedOption, 3);
  assert.deepEqual(result.options.map((o) => o.verdict), ["pay", "do_not_pay", "caution", "pay"]);
});

test("a budget is compared exactly, without float noise", () => {
  for (const [budgetUsd, amount] of [[0.07, "700000"], [0.29, "2900000"], [1.1, "11000000"]]) {
    assert.equal(inspect({ offer: offer([option({ amount })]), budgetUsd }).verdict, "pay", `${budgetUsd}`);
    const above = String(Number(amount) + 1);
    assert.equal(inspect({ offer: offer([option({ amount: above })]), budgetUsd }).verdict, "do_not_pay", `${budgetUsd}`);
  }
});

test("a request that cannot be inspected is refused", () => {
  for (const body of [
    undefined,
    [],
    {},
    { offer: offer() },
    { offer: offer(), budgetUsd: "1" },
    { offer: offer(), budgetUsd: 0 },
    { offer: offer(), budgetUsd: 1001 },
    { budgetUsd: 1 },
    { offer: "%%%", budgetUsd: 1 },
    { offer: { x402Version: 2 }, budgetUsd: 1 },
    { offer: offer([]), budgetUsd: 1 },
    { offer: offer([null]), budgetUsd: 1 },
    { offer: offer(Array(11).fill(option())), budgetUsd: 1 },
    { offer: offer(), budgetUsd: 1, network: "eip155:8453" },
    { offer: offer(), budgetUsd: 1, expectedPayTo: "nobody" },
    { offer: offer(), budgetUsd: 1, requestedUrl: "/paid" },
  ]) {
    assert.throws(() => inspect(body), BadRequest, JSON.stringify(body)?.slice(0, 80));
  }
});
