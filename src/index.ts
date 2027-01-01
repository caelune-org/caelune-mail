import { Hono } from "hono";
import { verifyAccountJwt } from "./account-jwt.ts";
import { MailAccountDO } from "./do/mail-account.ts";
import { ImapAuthError } from "./imap.ts";
import { isNativeAccount, NATIVE_ID, NATIVE_MAX_BYTES, nativeAddress, parseMailboxLocalPart } from "./native.ts";
import type { JwtClaims, MailAccountPublic, MailProvider, SendMailPayload } from "./types.ts";

export { MailAccountDO };

const app = new Hono<{ Bindings: Env; Variables: { user: JwtClaims } }>();

function mailNamespace(env: Env): DurableObjectNamespace<MailAccountDO> {
	return env.MAIL_DO as unknown as DurableObjectNamespace<MailAccountDO>;
}

function getMailStub(env: Env, userId: string): DurableObjectStub<MailAccountDO> {
	const ns = mailNamespace(env);
	return ns.get(ns.idFromName(`user:${userId}`), { locationHint: "apac-ne" });
}

function getNativeStub(env: Env, username: string): DurableObjectStub<MailAccountDO> {
	const ns = mailNamespace(env);
	return ns.get(ns.idFromName(`native:${username.toLowerCase()}`), { locationHint: "apac-ne" });
}

function nativePublic(username: string): MailAccountPublic {
	const email = nativeAddress(username);
	return {
		id: NATIVE_ID,
		provider: "caelune",
		email,
		displayName: username,
		imapHost: "",
		imapPort: 0,
		smtpHost: "",
		smtpPort: 0,
		authUser: email,
		sentFolder: "",
		trashFolder: "Trash",
		createdAt: 0,
	};
}

app.get("/api/health", (c) => c.json({ ok: true }));

app.use("/api/mail/*", async (c, next) => {
	const authHeader = c.req.header("Authorization");
	const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : (c.req.query("token") ?? "");
	const claims = await verifyAccountJwt(token);
	if (!claims) return c.json({ error: "未登录或登录已过期" }, 401);
	c.set("user", claims);
	await next();
});

app.get("/api/mail/ws", async (c) => {
	const stub = getMailStub(c.env, c.get("user").sub);
	return stub.fetch(c.req.raw);
});

app.get("/api/mail/ws/native", async (c) => {
	const stub = getNativeStub(c.env, c.get("user").username);
	return stub.fetch(c.req.raw);
});

app.get("/api/mail/accounts", async (c) => {
	const user = c.get("user");
	const stub = getMailStub(c.env, user.sub);
	const linked = await stub.listAccounts();
	return c.json({ accounts: [nativePublic(user.username), ...linked] });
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
	if (isNativeAccount(c.req.param("id"))) return c.json({ error: "本站邮箱无需授权码" }, 400);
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
	if (isNativeAccount(c.req.param("id"))) return c.json({ error: "本站邮箱不能删除" }, 400);
	const stub = getMailStub(c.env, c.get("user").sub);
	await stub.removeAccount(c.req.param("id"));
	return c.json({ ok: true });
});

app.get("/api/mail/accounts/:id/folders", async (c) => {
	try {
		const id = c.req.param("id");
		if (isNativeAccount(id)) {
			const stub = getNativeStub(c.env, c.get("user").username);
			return c.json({ folders: await stub.listNativeFolders() });
		}
		const stub = getMailStub(c.env, c.get("user").sub);
		return c.json({ folders: await stub.listFolders(id) });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "读取文件夹失败" }, 400);
	}
});

app.get("/api/mail/accounts/:id/messages", async (c) => {
	const folder = c.req.query("folder") || "INBOX";
	const limit = Math.min(100, Math.max(10, Number(c.req.query("limit") || 50)));
	const beforeUid = c.req.query("beforeUid") ? Number(c.req.query("beforeUid")) : undefined;
	try {
		const id = c.req.param("id");
		if (isNativeAccount(id)) {
			const stub = getNativeStub(c.env, c.get("user").username);
			return c.json(await stub.syncNativeHeaders(folder, limit, beforeUid));
		}
		const stub = getMailStub(c.env, c.get("user").sub);
		return c.json(await stub.syncHeaders(id, folder, limit, beforeUid));
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "同步邮件失败" }, 400);
	}
});

app.get("/api/mail/accounts/:id/messages/:uid/raw", async (c) => {
	const folder = c.req.query("folder") || "INBOX";
	const uid = Number(c.req.param("uid"));
	try {
		const id = c.req.param("id");
		const stub = isNativeAccount(id)
			? getNativeStub(c.env, c.get("user").username)
			: getMailStub(c.env, c.get("user").sub);
		const raw = isNativeAccount(id)
			? await stub.fetchNativeRaw(folder, uid)
			: await stub.fetchRawMessage(id, folder, uid);
		return new Response(raw as BodyInit, {
			headers: { "Content-Type": "application/octet-stream" },
		});
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "拉取正文失败" }, 400);
	}
});

app.post("/api/mail/accounts/:id/messages/:uid/flags", async (c) => {
	const body = await c.req.json<{ folder?: string; flags: string[]; mode: "add" | "remove" }>();
	const id = c.req.param("id");
	const folder = body.folder || "INBOX";
	const uid = Number(c.req.param("uid"));
	if (isNativeAccount(id)) {
		const stub = getNativeStub(c.env, c.get("user").username);
		await stub.setNativeFlags(folder, uid, body.flags, body.mode);
		return c.json({ ok: true });
	}
	const stub = getMailStub(c.env, c.get("user").sub);
	await stub.setFlags(id, folder, uid, body.flags, body.mode);
	return c.json({ ok: true });
});

app.delete("/api/mail/accounts/:id/messages/:uid", async (c) => {
	const folder = c.req.query("folder") || "INBOX";
	const id = c.req.param("id");
	const uid = Number(c.req.param("uid"));
	if (isNativeAccount(id)) {
		const stub = getNativeStub(c.env, c.get("user").username);
		await stub.deleteNativeMessage(folder, uid);
		return c.json({ ok: true });
	}
	const stub = getMailStub(c.env, c.get("user").sub);
	await stub.deleteMessage(id, folder, uid);
	return c.json({ ok: true });
});

app.post("/api/mail/send", async (c) => {
	const body = await c.req.json<SendMailPayload>();
	if (!body.accountId || !body.to?.length || !body.subject) {
		return c.json({ error: "收件人或主题不能为空" }, 400);
	}
	if (isNativeAccount(body.accountId)) return c.json({ error: "本站邮箱目前仅支持收信" }, 400);
	try {
		const stub = getMailStub(c.env, c.get("user").sub);
		await stub.sendMail(body);
		return c.json({ ok: true });
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "发信失败" }, 400);
	}
});

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

async function handleInboundEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
	const local = parseMailboxLocalPart(message.to);
	if (!local) {
		message.setReject("Address not accepted");
		return;
	}
	if (message.rawSize > NATIVE_MAX_BYTES) {
		message.setReject("Message too large");
		return;
	}
	const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
	await getNativeStub(env, local).ingestNative(raw, message.to);
}

export default {
	fetch: app.fetch,
	email: handleInboundEmail,
};
