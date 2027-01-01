import { DurableObject } from "cloudflare:workers";
import { decryptText, encryptText } from "../crypto.ts";
import { ImapAuthError, ImapClient } from "../imap.ts";
import { buildRfc5322Message, sendSmtpMail } from "../smtp.ts";
import type { ImapFolder, MailAccountPublic, MailHeaderItem, MailProvider, SendMailPayload, WsServerMessage } from "../types.ts";

type AccountRow = {
	id: string;
	provider: MailProvider;
	email: string;
	display_name: string;
	imap_host: string;
	imap_port: number;
	smtp_host: string;
	smtp_port: number;
	auth_user: string;
	encrypted_pass: string;
	sent_folder: string;
	trash_folder: string;
	created_at: number;
}

interface PooledImap {
	client: ImapClient;
	lastUsedAt: number;
	lastExists: number;
}

export class MailAccountDO extends DurableObject<Env> {
	private pool = new Map<string, PooledImap>();
	private authBlocked = new Set<string>();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			ctx.storage.sql.exec(`
				CREATE TABLE IF NOT EXISTS mail_accounts (
					id TEXT PRIMARY KEY,
					provider TEXT NOT NULL,
					email TEXT NOT NULL,
					display_name TEXT NOT NULL,
					imap_host TEXT NOT NULL,
					imap_port INTEGER NOT NULL,
					smtp_host TEXT NOT NULL,
					smtp_port INTEGER NOT NULL,
					auth_user TEXT NOT NULL,
					encrypted_pass TEXT NOT NULL,
					sent_folder TEXT NOT NULL,
					trash_folder TEXT NOT NULL,
					created_at INTEGER NOT NULL
				)
			`);
		});
	}

	async wipe(): Promise<void> {
		this.pool.clear();
		this.authBlocked.clear();
		await this.ctx.storage.deleteAll();
	}

	private getSecretKey(): string {
		return this.env.ENCRYPTION_KEY || "dev-fallback-encryption-key-change-me";
	}

	private toPublic(row: AccountRow): MailAccountPublic {
		return {
			id: row.id,
			provider: row.provider,
			email: row.email,
			displayName: row.display_name,
			imapHost: row.imap_host,
			imapPort: row.imap_port,
			smtpHost: row.smtp_host,
			smtpPort: row.smtp_port,
			authUser: row.auth_user,
			sentFolder: row.sent_folder,
			trashFolder: row.trash_folder,
			createdAt: row.created_at,
		};
	}

	private getAccountRow(accountId: string): AccountRow {
		const rows = this.ctx.storage.sql
			.exec<AccountRow>("SELECT * FROM mail_accounts WHERE id = ?", accountId)
			.toArray();
		if (rows.length === 0) throw new Error("邮箱账户不存在");
		return rows[0];
	}

	private broadcast(msg: WsServerMessage): void {
		const payload = JSON.stringify(msg);
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(payload);
			} catch {
				// ignore closed sockets
			}
		}
	}

	private async dropConnection(accountId: string): Promise<void> {
		const entry = this.pool.get(accountId);
		if (!entry) return;
		this.pool.delete(accountId);
		await entry.client.close();
	}

	private async getImapClient(accountId: string): Promise<{ client: ImapClient; row: AccountRow }> {
		if (this.authBlocked.has(accountId)) {
			throw new ImapAuthError("专用密码已失效，请重新更新授权码");
		}
		const row = this.getAccountRow(accountId);
		const existing = this.pool.get(accountId);
		if (existing) {
			try {
				await existing.client.noop();
				existing.lastUsedAt = Date.now();
				return { client: existing.client, row };
			} catch {
				await this.dropConnection(accountId);
			}
		}

		const appPassword = await decryptText(row.encrypted_pass, this.getSecretKey());
		const client = await ImapClient.connect(row.imap_host, row.imap_port);
		try {
			await client.login(row.auth_user, appPassword);
		} catch (err) {
			await client.close();
			if (err instanceof ImapAuthError) {
				this.authBlocked.add(accountId);
				this.broadcast({ type: "auth_error", accountId, message: err.message });
			}
			throw err;
		}
		this.pool.set(accountId, { client, lastUsedAt: Date.now(), lastExists: -1 });
		await this.scheduleKeepalive();
		return { client, row };
	}

	private async scheduleKeepalive(): Promise<void> {
		const current = await this.ctx.storage.getAlarm();
		if (!current) {
			await this.ctx.storage.setAlarm(Date.now() + 120_000);
		}
	}

	async listAccounts(): Promise<MailAccountPublic[]> {
		const rows = this.ctx.storage.sql
			.exec<AccountRow>("SELECT * FROM mail_accounts ORDER BY created_at ASC")
			.toArray();
		return rows.map((r) => this.toPublic(r));
	}

	async addAccount(input: {
		provider: MailProvider;
		email: string;
		displayName?: string;
		imapHost: string;
		imapPort: number;
		smtpHost: string;
		smtpPort: number;
		authUser?: string;
		appPassword: string;
	}): Promise<MailAccountPublic> {
		const email = input.email.trim();
		const authUser = (input.authUser || email).trim();
		const client = await ImapClient.connect(input.imapHost.trim(), input.imapPort);
		let sentFolder = input.provider === "icloud" ? "Sent Messages" : "Sent";
		let trashFolder = input.provider === "icloud" ? "Deleted Messages" : "Trash";
		try {
			await client.login(authUser, input.appPassword.trim());
			const folders = await client.listFolders();
			const sent = folders.find((f) => f.role === "sent");
			const trash = folders.find((f) => f.role === "trash");
			if (sent) sentFolder = sent.name;
			if (trash) trashFolder = trash.name;
		} finally {
			await client.close();
		}

		const id = crypto.randomUUID();
		const encryptedPass = await encryptText(input.appPassword.trim(), this.getSecretKey());
		const now = Date.now();
		this.ctx.storage.sql.exec(
			`INSERT INTO mail_accounts (
				id, provider, email, display_name, imap_host, imap_port,
				smtp_host, smtp_port, auth_user, encrypted_pass, sent_folder, trash_folder, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			input.provider,
			email,
			(input.displayName || email).trim(),
			input.imapHost.trim(),
			input.imapPort,
			input.smtpHost.trim(),
			input.smtpPort,
			authUser,
			encryptedPass,
			sentFolder,
			trashFolder,
			now,
		);
		this.authBlocked.delete(id);
		return this.toPublic(this.getAccountRow(id));
	}

	async updateAppPassword(accountId: string, newAppPassword: string): Promise<void> {
		const row = this.getAccountRow(accountId);
		const client = await ImapClient.connect(row.imap_host, row.imap_port);
		try {
			await client.login(row.auth_user, newAppPassword.trim());
		} finally {
			await client.close();
		}
		const encryptedPass = await encryptText(newAppPassword.trim(), this.getSecretKey());
		this.ctx.storage.sql.exec("UPDATE mail_accounts SET encrypted_pass = ? WHERE id = ?", encryptedPass, accountId);
		this.authBlocked.delete(accountId);
		await this.dropConnection(accountId);
	}

	async removeAccount(accountId: string): Promise<void> {
		await this.dropConnection(accountId);
		this.authBlocked.delete(accountId);
		this.ctx.storage.sql.exec("DELETE FROM mail_accounts WHERE id = ?", accountId);
	}

	async listFolders(accountId: string): Promise<ImapFolder[]> {
		const { client } = await this.getImapClient(accountId);
		return client.listFolders();
	}

	async syncHeaders(accountId: string, folder: string, limit = 50, beforeUid?: number): Promise<{ exists: number; items: MailHeaderItem[] }> {
		const { client } = await this.getImapClient(accountId);
		const res = await client.fetchRecentHeaders(folder, limit, beforeUid);
		const pooled = this.pool.get(accountId);
		if (pooled && folder.toUpperCase() === "INBOX") {
			pooled.lastExists = res.exists;
		}
		return res;
	}

	async fetchRawMessage(accountId: string, folder: string, uid: number): Promise<Uint8Array> {
		const { client } = await this.getImapClient(accountId);
		return client.fetchRawMessage(folder, uid);
	}

	async setFlags(accountId: string, folder: string, uid: number, flags: string[], mode: "add" | "remove"): Promise<void> {
		const { client } = await this.getImapClient(accountId);
		await client.setFlags(folder, uid, flags, mode);
	}

	async deleteMessage(accountId: string, folder: string, uid: number): Promise<void> {
		const { client } = await this.getImapClient(accountId);
		await client.deleteMessage(folder, uid);
	}

	async sendMail(payload: SendMailPayload): Promise<void> {
		const row = this.getAccountRow(payload.accountId);
		const appPassword = await decryptText(row.encrypted_pass, this.getSecretKey());
		const rawMessage = buildRfc5322Message(row.email, row.display_name, payload);
		const recipients = [...payload.to, ...(payload.cc ?? [])].filter((r) => r.trim().length > 0);
		await sendSmtpMail({
			host: row.smtp_host,
			port: row.smtp_port,
			authUser: row.auth_user,
			appPassword,
			fromEmail: row.email,
			recipients,
			rawMessage,
		});
		try {
			const { client } = await this.getImapClient(payload.accountId);
			await client.appendMessage(row.sent_folder, rawMessage, ["\\Seen"]);
		} catch {
			// Sending succeeded even if APPEND failed
		}
	}

	override async fetch(request: Request): Promise<Response> {
		if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
			const pair = new WebSocketPair();
			const [clientWs, serverWs] = Object.values(pair);
			this.ctx.acceptWebSocket(serverWs);
			await this.scheduleKeepalive();
			return new Response(null, { status: 101, webSocket: clientWs });
		}
		return new Response("Expected WebSocket", { status: 400 });
	}

	override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		if (typeof message !== "string") return;
		try {
			const data = JSON.parse(message) as { type: string };
			if (data.type === "ping") {
				ws.send(JSON.stringify({ type: "pong" } satisfies WsServerMessage));
			}
		} catch {
			// ignore malformed client messages
		}
	}

	override async alarm(): Promise<void> {
		const activeSockets = this.ctx.getWebSockets();
		if (activeSockets.length === 0) {
			for (const id of [...this.pool.keys()]) {
				await this.dropConnection(id);
			}
			return;
		}
		for (const [accountId, entry] of [...this.pool.entries()]) {
			try {
				const { exists } = await entry.client.select("INBOX");
				if (entry.lastExists >= 0 && exists > entry.lastExists) {
					this.broadcast({ type: "new_mail", accountId, folder: "INBOX", exists });
				}
				entry.lastExists = exists;
				entry.lastUsedAt = Date.now();
			} catch {
				await this.dropConnection(accountId);
			}
		}
		await this.ctx.storage.setAlarm(Date.now() + 120_000);
	}
}
