import { DurableObject } from "cloudflare:workers";
import { hashPassword, verifyPassword } from "../crypto.ts";

interface UserRow {
	id: string;
	username: string;
	password_hash: string;
	salt: string;
	created_at: number;
}

export class AuthDirectoryDO extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			ctx.storage.sql.exec(`
				CREATE TABLE IF NOT EXISTS users (
					id TEXT PRIMARY KEY,
					username TEXT UNIQUE NOT NULL,
					password_hash TEXT NOT NULL,
					salt TEXT NOT NULL,
					created_at INTEGER NOT NULL
				)
			`);
		});
	}

	async register(usernameRaw: string, password: string): Promise<{ ok: true; userId: string; username: string } | { ok: false; error: string }> {
		const username = usernameRaw.trim().toLowerCase();
		if (username.length < 3 || password.length < 6) {
			return { ok: false, error: "用户名至少3位且密码至少6位" };
		}
		const existing = this.ctx.storage.sql.exec<UserRow>("SELECT id FROM users WHERE username = ?", username).toArray();
		if (existing.length > 0) {
			return { ok: false, error: "用户名已存在" };
		}
		const { hash, salt } = await hashPassword(password);
		const userId = crypto.randomUUID();
		this.ctx.storage.sql.exec(
			"INSERT INTO users (id, username, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)",
			userId,
			username,
			hash,
			salt,
			Date.now(),
		);
		return { ok: true, userId, username };
	}

	async login(usernameRaw: string, password: string): Promise<{ ok: true; userId: string; username: string } | { ok: false; error: string }> {
		const username = usernameRaw.trim().toLowerCase();
		const rows = this.ctx.storage.sql
			.exec<UserRow>("SELECT id, username, password_hash, salt FROM users WHERE username = ?", username)
			.toArray();
		if (rows.length === 0) {
			return { ok: false, error: "用户名或密码错误" };
		}
		const user = rows[0];
		const valid = await verifyPassword(password, user.password_hash, user.salt);
		if (!valid) {
			return { ok: false, error: "用户名或密码错误" };
		}
		return { ok: true, userId: user.id, username: user.username };
	}
}
