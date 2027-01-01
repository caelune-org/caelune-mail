import { Caelune, type CaeluneUser } from "https://account.caelune.org/sdk.js";

const account = new Caelune({
	clientId: "caelune-mail",
	redirectUri: "https://mail.caelune.org/",
});

export async function restoreAccount(): Promise<{ token: string; username: string } | null> {
	const user = await account.current();
	if (!user || !account.token) return null;
	if (window.location.pathname !== "/") {
		history.replaceState(null, "", "/");
	}
	return { token: account.token, username: user.username };
}

export function startAccountLogin(): Promise<CaeluneUser> {
	return account.signIn();
}

export function signOutAccount(): Promise<void> {
	return account.signOut();
}
