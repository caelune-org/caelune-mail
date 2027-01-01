import { Hono } from "hono";
import { signJwt, verifyJwt } from "./crypto.ts";
import { AuthDirectoryDO } from "./do/auth-directory.ts";
import { MailAccountDO } from "./do/mail-account.ts";
import { ImapAuthError } from "./imap.ts";
import type { JwtClaims, MailProvider, SendMailPayload } from "./types.ts";

export { AuthDirectoryDO, MailAccountDO };

const app = new Hono<{ Bindings: Env; Variables: { user: JwtClaims } }>();

function getJwtSecret(env: Env): string {
	return env.JWT_SECRET || "dev-fallback-jwt-secret-change-me";
}

function getAuthStub(env: Env): DurableObjectStub<AuthDirectoryDO> {
	const ns = env.AUTH_DO as unknown as DurableObjectNamespace<AuthDirectoryDO>;
	return ns.get(ns.idFromName("global"));
}

function getMailStub(env: Env, userId: string): DurableObjectStub<MailAccountDO> {
	const ns = env.MAIL_DO as unknown as DurableObjectNamespace<MailAccountDO>;
	return ns.get(ns.idFromName(`user:${userId}`), { locationHint: "apac-ne" });
}

app.post("/api/auth/register", async (c) => {
	const body = await c.req.json<{ username?: string; password?: string }>();
	const res = await getAuthStub(c.env).register(body.username ?? "", body.password ?? "");
	if (!res.ok) return c.json({ error: res.error }, 400);
	const token = await signJwt({ sub: res.userId, username: res.username }, getJwtSecret(c.env));
	return c.json({ token, username: res.username });
});

app.post("/api/auth/login", async (c) => {
	const body = await c.req.json<{ username?: string; password?: string }>();
	const res = await getAuthStub(c.env).login(body.username ?? "", body.password ?? "");
	if (!res.ok) return c.json({ error: res.error }, 401);
	const token = await signJwt({ sub: res.userId, username: res.username }, getJwtSecret(c.env));
	return c.json({ token, username: res.username });
});

app.use("/api/mail/*", async (c, next) => {
	const authHeader = c.req.header("Authorization");
	const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : (c.req.query("token") ?? "");
	const claims = await verifyJwt(token, getJwtSecret(c.env));
	if (!claims) return c.json({ error: "未登录或登录已过期" }, 401);
	c.set("user", claims);
	await next();
});

app.get("/api/mail/ws", async (c) => {
	const stub = getMailStub(c.env, c.get("user").sub);
	return stub.fetch(c.req.raw);
});

app.get("/api/mail/accounts", async (c) => {
	const stub = getMailStub(c.env, c.get("user").sub);
	return c.json({ accounts: await stub.listAccounts() });
});

app.post("/api/mail/accounts", async (c) => {
	const body = await c.req.json<{
		provider?: MailProvider;
		email?: string;
		displayName?: string;
		imapHost?: string;
		imapPort?: number;
		smtpHost?: string;
		smtpPort?: number;
		authUser?: string;
		appPassword?: string;
	}>();
	if (!body.email || !body.appPassword || !body.imapHost || !body.smtpHost) {
		return c.json({ error: "请填写完整邮箱配置与专用密码" }, 400);
	}
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		const account = await stub.addAccount({
			provider: body.provider ?? "icloud",
			email: body.email,
			displayName: body.displayName,
			imapHost: body.imapHost,
			imapPort: body.imapPort ?? 993,
			smtpHost: body.smtpHost,
			smtpPort: body.smtpPort ?? 465,
			authUser: body.authUser,
			appPassword: body.appPassword,
		});
		return c.json({ account });
	} catch (err) {
		const msg = err instanceof Error ? err.message : "连接邮箱失败";
		return c.json({ error: msg }, err instanceof ImapAuthError ? 401 : 400);
	}
});

app.put("/api/mail/accounts/:id/password", async (c) => {
	const body = await c.req.json<{ appPassword?: string }>();
	if (!body.appPassword) return c.json({ error: "请输入新的专用密码" }, 400);
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		await stub.updateAppPassword(c.req.param("id"), body.appPassword);
		return c.json({ ok: true });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "验证失败" }, 400);
	}
});

app.delete("/api/mail/accounts/:id", async (c) => {
	const stub = getMailStub(c.env, c.get("user").sub);
	await stub.removeAccount(c.req.param("id"));
	return c.json({ ok: true });
});

app.get("/api/mail/accounts/:id/folders", async (c) => {
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		return c.json({ folders: await stub.listFolders(c.req.param("id")) });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "读取文件夹失败" }, 400);
	}
});

app.get("/api/mail/accounts/:id/messages", async (c) => {
	const folder = c.req.query("folder") || "INBOX";
	const limit = Math.min(100, Math.max(10, Number(c.req.query("limit") || 50)));
	const beforeUid = c.req.query("beforeUid") ? Number(c.req.query("beforeUid")) : undefined;
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		return c.json(await stub.syncHeaders(c.req.param("id"), folder, limit, beforeUid));
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "同步邮件失败" }, 400);
	}
});

app.get("/api/mail/accounts/:id/messages/:uid/raw", async (c) => {
	const folder = c.req.query("folder") || "INBOX";
	const uid = Number(c.req.param("uid"));
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		const raw = await stub.fetchRawMessage(c.req.param("id"), folder, uid);
		return new Response(raw as BodyInit, {
			headers: { "Content-Type": "application/octet-stream" },
		});
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "拉取正文失败" }, 400);
	}
});

app.post("/api/mail/accounts/:id/messages/:uid/flags", async (c) => {
	const body = await c.req.json<{ folder?: string; flags: string[]; mode: "add" | "remove" }>();
	const stub = getMailStub(c.env, c.get("user").sub);
	await stub.setFlags(c.req.param("id"), body.folder || "INBOX", Number(c.req.param("uid")), body.flags, body.mode);
	return c.json({ ok: true });
});

app.delete("/api/mail/accounts/:id/messages/:uid", async (c) => {
	const folder = c.req.query("folder") || "INBOX";
	const stub = getMailStub(c.env, c.get("user").sub);
	await stub.deleteMessage(c.req.param("id"), folder, Number(c.req.param("uid")));
	return c.json({ ok: true });
});

app.post("/api/mail/send", async (c) => {
	const body = await c.req.json<SendMailPayload>();
	if (!body.accountId || !body.to?.length || !body.subject) {
		return c.json({ error: "收件人或主题不能为空" }, 400);
	}
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		await stub.sendMail(body);
		return c.json({ ok: true });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "发信失败" }, 400);
	}
});

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
