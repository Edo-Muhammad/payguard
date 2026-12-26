// Adds a trustline to Circle's USDC on one account, so that the account can receive USDC. It sends no payment.
// Usage: PAYER_SECRET in the environment, then: node tools/add-usdc-trustline.mjs <public address> [testnet]
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const NETWORKS = {
  mainnet: { horizon: "https://horizon.stellar.org", passphrase: Networks.PUBLIC, issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" },
  testnet: { horizon: "https://horizon-testnet.stellar.org", passphrase: Networks.TESTNET, issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
};

function stop(message) {
  console.error(`Stopped: ${message}`);
  process.exit(1);
}

const [address, name = "mainnet"] = process.argv.slice(2);
const network = NETWORKS[name];
if (!address || !network) stop("usage: node tools/add-usdc-trustline.mjs <public address> [testnet]");

const secret = (process.env.PAYER_SECRET ?? "").trim();
delete process.env.PAYER_SECRET;
let key;
try {
  key = Keypair.fromSecret(secret);
} catch {
  stop("the secret key is missing or not valid. It starts with S and has 56 characters. Nothing was sent.");
}
if (key.publicKey() !== address) stop("this secret key belongs to another account. Nothing was sent.");

const server = new Horizon.Server(network.horizon);
const usdc = new Asset("USDC", network.issuer);
const hasTrustline = (account) => account.balances.some((b) => b.asset_code === "USDC" && b.asset_issuer === network.issuer);

try {
  const account = await server.loadAccount(address);
  if (hasTrustline(account)) {
    console.log(`Already done: ${address} has the USDC trustline on ${name}.`);
  } else {
    const tx = new TransactionBuilder(account, { fee: String(Number(BASE_FEE) * 100), networkPassphrase: network.passphrase })
      .addOperation(Operation.changeTrust({ asset: usdc }))
      .setTimeout(120)
      .build();
    tx.sign(key);
    const { hash } = await server.submitTransaction(tx);
    if (!hasTrustline(await server.loadAccount(address))) stop(`transaction ${hash} was sent, but the trustline is not visible yet. Run this again.`);
    console.log(`Done: ${address} can receive USDC on ${name}.`);
    console.log(`https://stellar.expert/explorer/${name === "mainnet" ? "public" : name}/tx/${hash}`);
  }
} catch (error) {
  if (error?.response?.status === 404) stop(`${address} is not active on ${name} yet: it needs XLM first.`);
  const codes = error?.response?.data?.extras?.result_codes;
  stop(codes ? JSON.stringify(codes) : error.message);
}
