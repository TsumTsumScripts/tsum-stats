// Discord signs every interaction: Ed25519 over the timestamp header followed by the raw body,
// with the app's public key (developer portal, General Information). A request that fails is
// answered 401, which is also what Discord checks for when the endpoint URL is saved: it sends
// a badly signed request and refuses the URL unless it is turned away.

/** How far a request's timestamp may be from now: a captured request can't be replayed later. */
export const MAX_SKEW_S = 300;

const hexBytes = (hex: string): Uint8Array | null => {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

// The imported key, kept per isolate; keyed by its hex so a test can use another.
let cached: { hex: string; key: Promise<CryptoKey> } | null = null;
const keyOf = (hex: string, raw: Uint8Array) => {
  if (cached?.hex !== hex) cached = { hex, key: crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]) };
  return cached.key;
};

/**
 * Whether body was sent by Discord: the signature checks out and the timestamp is within
 * MAX_SKEW_S of now (seconds since 1970). False for anything missing or malformed.
 */
export async function verify(publicKeyHex: string, signature: string | null, timestamp: string | null, body: string, now = Date.now() / 1000): Promise<boolean> {
  if (!signature || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_S) return false;
  const sig = hexBytes(signature), raw = hexBytes(publicKeyHex);
  if (!sig || sig.length !== 64 || !raw || raw.length !== 32) return false;
  try {
    return await crypto.subtle.verify("Ed25519", await keyOf(publicKeyHex, raw), sig, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}
