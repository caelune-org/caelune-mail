import { fromB64url } from "./account-b64.ts";
import type { JwtClaims } from "./types.ts";

const ISSUER = "https://account.caelune.org";
const AUD = "caelune-mail";
const enc = new TextEncoder();

let cached: { exp: number; keys: JsonWebKey[] } | null = null;

async function jwks(): Promise<JsonWebKey[]> {
	if (cached && cached.exp > Date.now()) return cached.keys;
	const res = await fetch(`${ISSUER}/oauth/jwks`);
	if (!res.ok) throw new Error("jwks fetch failed");
	const body = (await res.json()) as { keys: JsonWebKey[] };
	cached = { exp: Date.now() + 60 * 60 * 1000, keys: body.keys ?? [] };
	return cached.keys;
}

export async function verifyAccountJwt(token: string): Promise<JwtClaims | null> {
	const parts = token.split(".");
	if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
	let header: { kid?: string; alg?: string };
	let claims: {
		iss?: string;
		aud?: string;
		sub?: string;
		exp?: number;
		username?: string;
		preferred_username?: string;
	};
	try {
		header = JSON.parse(new TextDecoder().decode(fromB64url(parts[0]))) as typeof header;
		claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1]))) as typeof claims;
	} catch {
		return null;
	}
	if (header.alg !== "ES256") return null;
	if (claims.iss !== ISSUER || claims.aud !== AUD || !claims.sub) return null;
	if ((claims.exp ?? 0) < Math.floor(Date.now() / 1000)) return null;
	const keys = await jwks();
	const jwk = keys.find((k) => "kid" in k && k.kid === header.kid) ?? keys[0];
	if (!jwk) return null;
	const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
	const ok = await crypto.subtle.verify(
		{ name: "ECDSA", hash: "SHA-256" },
		key,
		fromB64url(parts[2]) as BufferSource,
		enc.encode(`${parts[0]}.${parts[1]}`),
	);
	if (!ok) return null;
	const username = claims.username || claims.preferred_username;
	if (!username) return null;
	return { sub: claims.sub, username, exp: claims.exp ?? 0 };
}
