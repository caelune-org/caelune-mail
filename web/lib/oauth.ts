const ACCOUNT = "https://account.caelune.org";
const CLIENT_ID = "caelune-mail";
const REDIRECT = "https://mail.caelune.org/auth/callback";

function randomId(bytes = 32): string {
	const u8 = crypto.getRandomValues(new Uint8Array(bytes));
	let bin = "";
	for (const b of u8) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256b64url(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	const bytes = new Uint8Array(digest);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function startAccountLogin(): Promise<void> {
	const verifier = randomId(32);
	const state = randomId(16);
	sessionStorage.setItem("caelune_oauth_verifier", verifier);
	sessionStorage.setItem("caelune_oauth_state", state);
	const url = new URL(`${ACCOUNT}/oauth/authorize`);
	url.searchParams.set("client_id", CLIENT_ID);
	url.searchParams.set("redirect_uri", REDIRECT);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", "openid profile");
	url.searchParams.set("state", state);
	url.searchParams.set("code_challenge", await sha256b64url(verifier));
	url.searchParams.set("code_challenge_method", "S256");
	window.location.href = url.toString();
}

export async function completeAccountLogin(): Promise<{ token: string; username: string } | null> {
	if (window.location.pathname !== "/auth/callback") return null;
	const params = new URLSearchParams(window.location.search);
	const code = params.get("code");
	const state = params.get("state");
	const saved = sessionStorage.getItem("caelune_oauth_state");
	const verifier = sessionStorage.getItem("caelune_oauth_verifier") ?? "";
	sessionStorage.removeItem("caelune_oauth_state");
	sessionStorage.removeItem("caelune_oauth_verifier");
	if (!code) {
		const err = params.get("error_description") || params.get("error");
		if (err) throw new Error(err);
		return null;
	}
	if (state !== saved) throw new Error("登录状态无效");
	const res = await fetch(`${ACCOUNT}/oauth/token`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT,
			client_id: CLIENT_ID,
			code_verifier: verifier,
		}),
	});
	const data = (await res.json()) as { access_token?: string; username?: string; error?: string };
	if (!res.ok || !data.access_token || !data.username) {
		throw new Error(data.error || "换票失败");
	}
	history.replaceState(null, "", "/");
	return { token: data.access_token, username: data.username };
}
