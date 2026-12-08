// Discord signs every interaction: Ed25519 over the timestamp header's bytes followed by the raw
// body's bytes, with the app's public key (developer portal, General Information). A request
// that fails is answered 401, which is also what Discord checks for when the endpoint URL is
// saved: it sends a badly signed request and refuses the URL unless it is turned away.
//
// The timestamp's age is not checked: Discord's docs ask only for the signature, and a stale
// check that misjudged real traffic would refuse it silently. A replayed interaction can do no
// harm here: every command only reads public stats, and its reply token is single-use.

/** Why a request was refused, for the Worker's log. */
export type Refusal = "missing" | "format" | "signature";

const hexBytes = (hex: string): Uint8Array | null => {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

// The imported key, kept per isolate; keyed by its hex so a test can use another.
let cached: { hex: string; key: Promise<CryptoKey> } | null = null;
/** The public key as a CryptoKey; rejects when the hex isn't a 32-byte Ed25519 key. */
export const importKey = (hex: string): Promise<CryptoKey> => {
  if (cached?.hex !== hex) {
    const raw = hexBytes(hex);
    const key = raw && raw.length === 32
      ? crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"])
      : Promise.reject(new Error("DISCORD_PUBLIC_KEY is not 64 hex characters"));
    key.catch(() => {}); // kept for the next call; each caller sees the rejection itself
    cached = { hex, key };
  }
  return cached.key;
};

/** Null when body (the raw bytes as received) was signed by Discord, else why not. */
export async function verify(publicKeyHex: string, signature: string | null, timestamp: string | null, body: Uint8Array): Promise<Refusal | null> {
  if (!signature || !timestamp) return "missing";
  const sig = hexBytes(signature);
  if (!sig || sig.length !== 64) return "format";
  const ts = new TextEncoder().encode(timestamp);
  const signed = new Uint8Array(ts.length + body.length);
  signed.set(ts);
  signed.set(body, ts.length);
  try {
    return (await crypto.subtle.verify("Ed25519", await importKey(publicKeyHex), sig, signed)) ? null : "signature";
  } catch {
    return "signature";
  }
}
