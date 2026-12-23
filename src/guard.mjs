// PayGuard's rules: read an x402 offer (what a seller answers with a 402) and say whether an agent should pay it.
// Pure functions: no network, no clock, no key. The same offer and policy always give the same answer.
import { StrKey } from "@stellar/stellar-sdk";

/** Circle's USDC on each Stellar network, as a Stellar Asset Contract. It has 7 decimals. */
export const USDC = {
  "stellar:testnet": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  "stellar:pubnet": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
};
const UNITS_PER_USDC = 10_000_000;
/** The all-zero account: a valid address nobody holds the key of. Money sent there is lost. */
const ZERO_ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));

export const MAX_OPTIONS = 10;
export const MAX_BUDGET_USD = 1000;
export const LONG_LIFETIME_SECONDS = 300;

/** The request cannot be inspected at all. The route answers 400, so the buyer is not charged. */
export class BadRequest extends Error {}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isAddress = (value) =>
  typeof value === "string" && (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value));
/** What the seller wrote is quoted in findings: keep it short. */
const quote = (value) => JSON.stringify(value)?.slice(0, 80) ?? "nothing";

function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** The offer as an object: either decoded JSON, or the raw base64 value of the PAYMENT-REQUIRED header. */
function readOffer(offer) {
  let decoded = offer;
  if (typeof offer === "string") {
    try {
      decoded = JSON.parse(Buffer.from(offer, "base64").toString("utf8"));
    } catch {
      throw new BadRequest("offer is not a base64 PAYMENT-REQUIRED header holding JSON");
    }
  }
  if (!isObject(decoded)) {
    throw new BadRequest("offer is required: the PAYMENT-REQUIRED header of a 402, or the JSON it decodes to");
  }
  if (!Array.isArray(decoded.accepts) || decoded.accepts.length === 0 || decoded.accepts.length > MAX_OPTIONS) {
    throw new BadRequest(`offer.accepts must list 1 to ${MAX_OPTIONS} payment options`);
  }
  if (!decoded.accepts.every(isObject)) throw new BadRequest("every entry of offer.accepts must be an object");
  return decoded;
}

function readPolicy({ budgetUsd, network, expectedPayTo, requestedUrl }) {
  if (typeof budgetUsd !== "number" || !(budgetUsd > 0) || budgetUsd > MAX_BUDGET_USD) {
    throw new BadRequest(`budgetUsd is required: the most you will pay for this call, above 0 and up to ${MAX_BUDGET_USD}`);
  }
  if (network !== undefined && !Object.hasOwn(USDC, network)) {
    throw new BadRequest("network must be stellar:testnet or stellar:pubnet");
  }
  if (expectedPayTo !== undefined && !isAddress(expectedPayTo)) {
    throw new BadRequest("expectedPayTo must be a Stellar address (G... or C...)");
  }
  const url = requestedUrl === undefined ? undefined : parseUrl(requestedUrl);
  if (requestedUrl !== undefined && url === undefined) throw new BadRequest("requestedUrl must be an absolute URL");
  // Rounded down: a budget is never exceeded by rounding. The epsilon absorbs float noise (0.07 * 1e7).
  return { budget: BigInt(Math.floor(budgetUsd * UNITS_PER_USDC + 1e-6)), budgetUsd, network, expectedPayTo, url };
}

function formatUsd(units) {
  const whole = units / BigInt(UNITS_PER_USDC);
  const fraction = (units % BigInt(UNITS_PER_USDC)).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction === "" ? `${whole}` : `${whole}.${fraction}`;
}

/** One payment option against the policy. */
function inspectOption(option, policy) {
  const findings = [];
  const block = (code, message) => findings.push({ severity: "block", code, message });
  const warn = (code, message) => findings.push({ severity: "warn", code, message });
  const { scheme, network, asset, amount, payTo, maxTimeoutSeconds: lifetime } = option;

  if (scheme !== "exact") {
    block("unsupported_scheme", `the scheme is ${quote(scheme)}; only "exact" has a fixed price that can be checked`);
  }

  const known = typeof network === "string" && Object.hasOwn(USDC, network);
  if (!known) {
    block("unsupported_network", `${quote(network)} is not a Stellar network PayGuard knows`);
  } else if (policy.network !== undefined && network !== policy.network) {
    block("wrong_network", `the offer is on ${network}, you asked for ${policy.network}`);
  }

  // The price means something only in an asset whose value and decimals are known.
  const isUsdc = known && asset === USDC[network];
  if (known && !isUsdc) {
    if (Object.values(USDC).includes(asset)) {
      block("asset_of_other_network", `the asset is the USDC of another network, not of ${network}`);
    } else {
      block("unknown_asset", "the asset is not Circle's USDC on this network: its real price cannot be checked");
    }
  }

  let amountUsd = null;
  if (typeof amount !== "string" || !/^[0-9]{1,30}$/.test(amount) || BigInt(amount) === 0n) {
    block("invalid_amount", "the amount must be a positive whole number of base units, as a string");
  } else if (isUsdc) {
    amountUsd = formatUsd(BigInt(amount));
    if (BigInt(amount) > policy.budget) {
      block("over_budget", `the price is ${amountUsd} USDC, your budget is ${policy.budgetUsd}`);
    }
  }

  if (!isAddress(payTo)) {
    block("invalid_pay_to", "payTo is not a valid Stellar address (its checksum fails, or it is missing)");
  } else if (payTo === ZERO_ACCOUNT) {
    block("burn_address", "payTo is the all-zero account: nobody can ever spend what is sent there");
  } else if (policy.expectedPayTo !== undefined && payTo !== policy.expectedPayTo) {
    block("pay_to_changed", "payTo is not the address you expected: the seller changed it, or someone else did");
  }

  if (!Number.isFinite(lifetime) || lifetime <= 0) {
    block("invalid_lifetime", "maxTimeoutSeconds must be a positive number");
  } else if (lifetime > LONG_LIFETIME_SECONDS) {
    warn("long_lifetime", `a signed payment stays usable for ${lifetime} s; ${LONG_LIFETIME_SECONDS} s or less is safer`);
  }

  if (known && option.extra?.areFeesSponsored !== true) {
    warn("fees_not_sponsored", "the offer does not say that the facilitator pays the network fee");
  }

  return { network: known ? network : null, payTo: isAddress(payTo) ? payTo : null, amountUsd, findings };
}

/** What is wrong with the offer as a whole, whichever option is paid. */
function inspectEnvelope(offer, policy) {
  const findings = [];
  if (offer.x402Version !== 2) {
    findings.push({ severity: "block", code: "unsupported_version", message: `x402Version is ${quote(offer.x402Version)}, not 2` });
  }
  const resource = parseUrl(offer.resource?.url);
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(resource?.hostname);
  if (resource === undefined) {
    findings.push({ severity: "warn", code: "no_resource", message: "the offer does not say which URL it is for" });
  } else {
    if (resource.protocol !== "https:" && !isLocal) {
      findings.push({ severity: "warn", code: "not_https", message: "the paid URL is not https: the offer can be altered on its way" });
    }
    if (policy.url !== undefined && resource.host !== policy.url.host) {
      findings.push({
        severity: "block",
        code: "resource_mismatch",
        message: `you called ${policy.url.host}, the offer is for ${resource.host.slice(0, 80)}`,
      });
    }
  }
  return findings;
}

function verdictOf(findings) {
  if (findings.some((f) => f.severity === "block")) return "do_not_pay";
  return findings.length > 0 ? "caution" : "pay";
}

/**
 * Inspect an offer. `body`: { offer, budgetUsd, network?, expectedPayTo?, requestedUrl? }.
 * The answer recommends the cheapest option among those with the best verdict; null when none should be paid.
 */
export function inspect(body) {
  if (!isObject(body)) throw new BadRequest("a JSON object is required");
  const policy = readPolicy(body);
  const offer = readOffer(body.offer);
  const general = inspectEnvelope(offer, policy);
  const options = offer.accepts.map((option, index) => {
    const result = inspectOption(option, policy);
    return { index, verdict: verdictOf([...general, ...result.findings]), ...result };
  });

  const rank = { pay: 0, caution: 1 };
  const [best] = options
    .filter((o) => o.verdict !== "do_not_pay")
    .sort((a, b) => rank[a.verdict] - rank[b.verdict] || Number(a.amountUsd) - Number(b.amountUsd));
  return { verdict: best?.verdict ?? "do_not_pay", recommendedOption: best?.index ?? null, findings: general, options };
}
