import type { JwtClaims } from "./types.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str: string): Uint8Array {
	const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
	const bin = atob(padded);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export async function hashPassword(password: string, existingSalt?: string): Promise<{ hash: string; salt: string }> {
	const saltBytes = existingSalt ? fromBase64Url(existingSalt) : crypto.getRandomValues(new Uint8Array(16));
	const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", salt: saltBytes as BufferSource, iterations: 100_000, hash: "SHA-256" },
		keyMaterial,
		256,
	);
	return {
		hash: toBase64Url(new Uint8Array(bits)),
		salt: toBase64Url(saltBytes),
	};
}

export async function verifyPassword(password: string, expectedHash: string, salt: string): Promise<boolean> {
	const { hash } = await hashPassword(password, salt);
	if (hash.length !== expectedHash.length) return false;
	let diff = 0;
	for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ expectedHash.charCodeAt(i);
	return diff === 0;
}

async function importAesKey(secret: string): Promise<CryptoKey> {
	const digest = await crypto.subtle.digest("SHA-256", enc.encode(secret));
	return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptText(plain: string, secret: string): Promise<string> {
	const key = await importAesKey(secret);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain));
	return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptText(payload: string, secret: string): Promise<string> {
	const [ivPart, cipherPart] = payload.split(".");
	if (!ivPart || !cipherPart) throw new Error("Invalid encrypted payload");
	const key = await importAesKey(secret);
	const plain = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: fromBase64Url(ivPart) as BufferSource },
		key,
		fromBase64Url(cipherPart) as BufferSource,
	);
	return dec.decode(plain);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		enc.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

export async function signJwt(claims: Omit<JwtClaims, "exp">, secret: string, ttlSeconds = 7 * 86400): Promise<string> {
	const header = toBase64Url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
	const payloadObj: JwtClaims = { ...claims, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
	const payload = toBase64Url(enc.encode(JSON.stringify(payloadObj)));
	const key = await importHmacKey(secret);
	const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${payload}`));
	return `${header}.${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyJwt(token: string, secret: string): Promise<JwtClaims | null> {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const [header, payload, sig] = parts;
	const key = await importHmacKey(secret);
	const valid = await crypto.subtle.verify(
		"HMAC",
		key,
		fromBase64Url(sig) as BufferSource,
		enc.encode(`${header}.${payload}`),
	);
	if (!valid) return null;
	try {
		const claims = JSON.parse(dec.decode(fromBase64Url(payload))) as JwtClaims;
		if (!claims.sub || claims.exp < Math.floor(Date.now() / 1000)) return null;
		return claims;
	} catch {
		return null;
	}
}
