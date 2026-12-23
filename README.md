# PayGuard

**An agent pays $0.01 to find out whether it should pay someone else.**

An agent that buys over [x402](https://x402.org) gets a price tag from a server it does not know: a network, a token, an
amount, an address. If it signs without looking, a wrong token, a swapped address or a price a hundred times too high is
paid all the same. PayGuard is one paid route on Stellar that reads that price tag (the `PAYMENT-REQUIRED` offer of a
402) and answers `pay`, `caution` or `do_not_pay`, with the reasons.

It is plain computation: no outside API, no model, no database. The same question always gets the same answer.

## Use it

`POST /paid`, $0.01 in USDC per call.

| Field | Required | What it is |
| --- | --- | --- |
| `offer` | yes | The other seller's `PAYMENT-REQUIRED` header as it came (base64), or the JSON it decodes to |
| `budgetUsd` | yes | The most you will pay for that call, above 0 and up to 1000 |
| `network` | no | `stellar:testnet` or `stellar:pubnet`: refuse an offer on the other one |
| `expectedPayTo` | no | The address you paid last time: refuse an offer that changed it |
| `requestedUrl` | no | The URL you called: refuse an offer made for another host |

The answer to an offer of 0.5 USDC with a budget of 0.05 (shortened):

```json
{
  "verdict": "do_not_pay",
  "recommendedOption": null,
  "findings": [],
  "options": [
    {
      "index": 0,
      "verdict": "do_not_pay",
      "amountUsd": "0.5",
      "findings": [
        { "severity": "block", "code": "over_budget", "message": "the price is 0.5 USDC, your budget is 0.05" }
      ]
    }
  ]
}
```

When an offer has several options, `recommendedOption` is the index of the cheapest one among those with the best verdict.

| Verdict | Findings that lead to it |
| --- | --- |
| `do_not_pay` | `over_budget`, `invalid_amount`, `unknown_asset`, `asset_of_other_network`, `wrong_network`, `unsupported_network`, `unsupported_scheme`, `unsupported_version`, `invalid_pay_to`, `burn_address`, `pay_to_changed`, `resource_mismatch`, `invalid_lifetime` |
| `caution` | `long_lifetime` (over 300 s), `fees_not_sponsored`, `not_https`, `no_resource` |
| `pay` | none |

**When you are charged.** `do_not_pay` is a useful answer, so it is charged. A request PayGuard cannot inspect (no offer,
no budget, not JSON) gets a 4xx, and the payment is not settled. Wasit's check X402-11 tests exactly that.

**What it does not tell you.** `pay` means the offer is well formed, in real USDC and within your limits. It does not mean
the seller is honest or will deliver. PayGuard does not read the chain, so it does not know if `payTo` can receive USDC.

## Run it

You need Node 22 or later, git, and two Stellar **testnet** accounts with a USDC trustline: one receives (its address goes
in `wasit.config.json`, `environments.testnet.pinned.payTo`), one pays and holds test USDC from
[faucet.circle.com](https://faucet.circle.com).

```sh
npm ci
npm test     # offline, no key needed
npm start    # http://127.0.0.1:4413/paid on testnet
```

The seller holds no Stellar secret key. Without `OZ_API_KEY` it uses the public testnet facilitator at x402.org; with it,
OpenZeppelin's. On mainnet (`X402_NETWORK=stellar:pubnet`, port 4414) the key is required.

### The buyer agent

`agent.mjs` is a small buyer, on testnet only. It asks a seller for its price, pays PayGuard to look at the offer, and
says whether it would pay. Before it signs, it runs the same rules on PayGuard's own offer, with the address pinned. It
never pays the seller it asks about.

With the seller running, in a second terminal that has the testnet payer's key in `STELLAR_PRIVATE_KEY`:

```sh
node agent.mjs http://127.0.0.1:4413/paid 0.05     # asks about PayGuard itself: within budget
node agent.mjs http://127.0.0.1:4413/paid 0.001    # the same offer, over budget
```

Run one payment at a time. When two payments were sent at once through the public testnet facilitator, one of them
failed with `settle_exact_stellar_transaction_submission_failed`; the agent prints that reason, and a retry works.

## How Wasit is set up

[Wasit](https://github.com/wasit-labs/wasit) plays the paying agent and confirms the settlement on the chain.
`wasit.config.json` pins the receiving address and the USDC contract on testnet and mainnet, sends a real offer as the
valid request, and declares a body without an offer as the `reject` case.

```sh
npx -y @wasit-dev/cli@0.8.0 run --read-only --start    # testnet, X402-01 to X402-05, no key
npx -y @wasit-dev/cli@0.8.0 run --start                # testnet, X402-01 to X402-11, needs STELLAR_PRIVATE_KEY
npx -y @wasit-dev/cli@0.8.0 run --read-only --env mainnet    # mainnet, X402-01 to X402-05, with the mainnet seller running
```

In CI (`.github/workflows/wasit.yml`): the free checks run on every pull request. A push to `main` also runs the testnet
payment checks (secret `WASIT_TESTNET_PAYER`) and the read-only mainnet checks (secret `OZ_MAINNET_API_KEY`).

## What was built during the build days (Dec 22–24, 2026)

This started from [wasit-starter](https://github.com/wasit-labs/wasit-starter), which provides the server, the settings,
the Wasit workflow and the route's skeleton. New here:

- `src/guard.mjs`: the rules, and `src/routes.mjs`: the paid route that sells them
- `agent.mjs`: the buyer agent
- `test/guard.test.mjs`, `test/agent.test.mjs`, and the changes in `test/routes.test.mjs`
- the valid request and the reject case in `wasit.config.json`

Built with the help of Claude Code.

## License

MIT. See `LICENSE`.
