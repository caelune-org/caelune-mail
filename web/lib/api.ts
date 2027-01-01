import type { ImapFolder, MailAccountPublic, MailHeaderItem, MailProvider, SendMailPayload } from "../../src/types.ts";

const TOKEN_KEY = "caelune_mail_token";
const USER_KEY = "caelune_mail_username";

export function getSavedSession(): { token: string; username: string } | null {
	const token = localStorage.getItem(TOKEN_KEY);
	const username = localStorage.getItem(USER_KEY);
	if (!token || !username) return null;
	return { token, username };
}

export function saveSession(token: string, username: string): void {
	localStorage.setItem(TOKEN_KEY, token);
	localStorage.setItem(USER_KEY, username);
}

export function clearSession(): void {
	localStorage.removeItem(TOKEN_KEY);
	localStorage.removeItem(USER_KEY);
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
	const session = getSavedSession();
	const headers = new Headers(init?.headers);
	if (!headers.has("Content-Type") && init?.body) headers.set("Content-Type", "application/json");
	if (session) headers.set("Authorization", `Bearer ${session.token}`);

	const res = await fetch(path, { ...init, headers });
	const data = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok) {
		throw new Error(data.error || `请求失败 (${res.status})`);
	}
	return data;
}

export const api = {
	register: (username: string, password: string) =>
		apiJson<{ token: string; username: string }>("/api/auth/register", {
			method: "POST",
			body: JSON.stringify({ username, password }),
		}),
	login: (username: string, password: string) =>
		apiJson<{ token: string; username: string }>("/api/auth/login", {
			method: "POST",
			body: JSON.stringify({ username, password }),
		}),
	listAccounts: () => apiJson<{ accounts: MailAccountPublic[] }>("/api/mail/accounts"),
	addAccount: (payload: {
		provider: MailProvider;
		email: string;
		displayName?: string;
		imapHost: string;
		imapPort: number;
		smtpHost: string;
		smtpPort: number;
		authUser?: string;
		appPassword: string;
	}) =>
		apiJson<{ account: MailAccountPublic }>("/api/mail/accounts", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	updatePassword: (accountId: string, appPassword: string) =>
		apiJson<{ ok: boolean }>(`/api/mail/accounts/${accountId}/password`, {
			method: "PUT",
			body: JSON.stringify({ appPassword }),
		}),
	removeAccount: (accountId: string) =>
		apiJson<{ ok: boolean }>(`/api/mail/accounts/${accountId}`, { method: "DELETE" }),
	listFolders: (accountId: string) =>
		apiJson<{ folders: ImapFolder[] }>(`/api/mail/accounts/${accountId}/folders`),
	syncHeaders: (accountId: string, folder: string, limit = 50, beforeUid?: number) => {
		const params = new URLSearchParams({ folder, limit: String(limit) });
		if (beforeUid) params.set("beforeUid", String(beforeUid));
		return apiJson<{ exists: number; items: MailHeaderItem[] }>(`/api/mail/accounts/${accountId}/messages?${params}`);
	},
	fetchRaw: async (accountId: string, folder: string, uid: number): Promise<Uint8Array> => {
		const session = getSavedSession();
		const params = new URLSearchParams({ folder });
		const res = await fetch(`/api/mail/accounts/${accountId}/messages/${uid}/raw?${params}`, {
			headers: session ? { Authorization: `Bearer ${session.token}` } : undefined,
		});
		if (!res.ok) {
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			throw new Error(data.error || "拉取邮件正文失败");
		}
		return new Uint8Array(await res.arrayBuffer());
	},
	setFlags: (accountId: string, folder: string, uid: number, flags: string[], mode: "add" | "remove") =>
		apiJson<{ ok: boolean }>(`/api/mail/accounts/${accountId}/messages/${uid}/flags`, {
			method: "POST",
			body: JSON.stringify({ folder, flags, mode }),
		}),
	deleteMessage: (accountId: string, folder: string, uid: number) =>
		apiJson<{ ok: boolean }>(`/api/mail/accounts/${accountId}/messages/${uid}?${new URLSearchParams({ folder })}`, {
			method: "DELETE",
		}),
	sendMail: (payload: SendMailPayload) =>
		apiJson<{ ok: boolean }>("/api/mail/send", {
			method: "POST",
			body: JSON.stringify(payload),
		}),
};
