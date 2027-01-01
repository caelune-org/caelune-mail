export const NATIVE_ID = "caelune";
export const NATIVE_DOMAIN = "caelune.org";
export const NATIVE_MAX_BYTES = 8 * 1024 * 1024;

const LOCAL_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export function nativeAddress(username: string): string {
	return `${username.trim().toLowerCase()}@${NATIVE_DOMAIN}`;
}

export function parseMailboxLocalPart(to: string): string | null {
	const trimmed = to.trim().toLowerCase();
	const angle = /<([^>]+)>/.exec(trimmed);
	const addr = (angle?.[1] ?? trimmed).replace(/^mailto:/i, "");
	const at = addr.lastIndexOf("@");
	if (at < 0) return null;
	if (addr.slice(at + 1) !== NATIVE_DOMAIN) return null;
	let local = addr.slice(0, at);
	const plus = local.indexOf("+");
	if (plus >= 0) local = local.slice(0, plus);
	if (!LOCAL_RE.test(local)) return null;
	return local;
}

export function toStoredBlob(raw: Uint8Array): ArrayBuffer {
	return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

export function isNativeAccount(accountId: string): boolean {
	return accountId === NATIVE_ID;
}
