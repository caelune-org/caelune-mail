import { connect } from "cloudflare:sockets";
import type { ImapFolder, MailHeaderItem } from "./types.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

class BufferedSocketReader {
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	private buf = new Uint8Array(0);

	constructor(readable: ReadableStream<Uint8Array>) {
		this.reader = readable.getReader();
	}

	private async fill(): Promise<boolean> {
		const { value, done } = await this.reader.read();
		if (done || !value) return false;
		const merged = new Uint8Array(this.buf.length + value.length);
		merged.set(this.buf, 0);
		merged.set(value, this.buf.length);
		this.buf = merged;
		return true;
	}

	async readLine(): Promise<string> {
		while (true) {
			for (let i = 0; i < this.buf.length - 1; i++) {
				if (this.buf[i] === 13 && this.buf[i + 1] === 10) {
					const line = dec.decode(this.buf.subarray(0, i));
					this.buf = this.buf.subarray(i + 2);
					return line;
				}
			}
			if (!(await this.fill())) {
				throw new Error("IMAP connection closed unexpectedly");
			}
		}
	}

	async readExact(n: number): Promise<Uint8Array> {
		while (this.buf.length < n) {
			if (!(await this.fill())) {
				throw new Error("IMAP connection closed while reading literal");
			}
		}
		const chunk = this.buf.slice(0, n);
		this.buf = this.buf.subarray(n);
		return chunk;
	}

	close(): void {
		this.reader.releaseLock();
	}
}

export class ImapAuthError extends Error {}

interface ImapResponseBlock {
	lines: string[];
	literals: Uint8Array[];
	status: "OK" | "NO" | "BAD";
	text: string;
}

function quoteImap(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function decodeMimeWords(input: string): string {
	return input.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_m, charset: string, encoding: string, data: string) => {
		try {
			let bytes: Uint8Array;
			if (encoding.toUpperCase() === "B") {
				const bin = atob(data);
				bytes = new Uint8Array(bin.length);
				for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
			} else {
				const raw = data.replace(/_/g, " ");
				const out: number[] = [];
				for (let i = 0; i < raw.length; i++) {
					if (raw[i] === "=" && i + 2 < raw.length) {
						out.push(Number.parseInt(raw.slice(i + 1, i + 3), 16));
						i += 2;
					} else {
						out.push(raw.charCodeAt(i));
					}
				}
				bytes = new Uint8Array(out);
			}
			return new TextDecoder(charset).decode(bytes);
		} catch {
			return data;
		}
	});
}

function parseHeaderFields(rawHeader: string): Record<string, string> {
	const unfolded = rawHeader.replace(/\r?\n[ \t]+/g, " ");
	const out: Record<string, string> = {};
	for (const line of unfolded.split(/\r?\n/)) {
		const idx = line.indexOf(":");
		if (idx <= 0) continue;
		const key = line.slice(0, idx).trim().toLowerCase();
		const val = decodeMimeWords(line.slice(idx + 1).trim());
		out[key] = val;
	}
	return out;
}

export class ImapClient {
	private socket: Socket;
	private reader: BufferedSocketReader;
	private writer: WritableStreamDefaultWriter<Uint8Array>;
	private tagSeq = 0;
	private closed = false;

	private constructor(socket: Socket) {
		this.socket = socket;
		this.reader = new BufferedSocketReader(socket.readable);
		this.writer = socket.writable.getWriter();
	}

	static async connect(host: string, port: number): Promise<ImapClient> {
		const socket = connect({ hostname: host, port }, { secureTransport: "on", allowHalfOpen: false });
		const client = new ImapClient(socket);
		const greeting = await client.reader.readLine();
		if (!greeting.startsWith("* OK") && !greeting.startsWith("* PREAUTH")) {
			await client.close();
			throw new Error(`Unexpected IMAP greeting: ${greeting}`);
		}
		return client;
	}

	private nextTag(): string {
		this.tagSeq += 1;
		return `A${String(this.tagSeq).padStart(4, "0")}`;
	}

	private async command(cmd: string): Promise<ImapResponseBlock> {
		const tag = this.nextTag();
		await this.writer.write(enc.encode(`${tag} ${cmd}\r\n`));
		const lines: string[] = [];
		const literals: Uint8Array[] = [];

		while (true) {
			const line = await this.reader.readLine();
			if (line.startsWith(`${tag} `)) {
				const rest = line.slice(tag.length + 1);
				const spaceIdx = rest.indexOf(" ");
				const status = (spaceIdx > 0 ? rest.slice(0, spaceIdx) : rest) as "OK" | "NO" | "BAD";
				const text = spaceIdx > 0 ? rest.slice(spaceIdx + 1) : "";
				return { lines, literals, status, text };
			}
			lines.push(line);
			const litMatch = line.match(/\{(\d+)\}$/);
			if (litMatch) {
				const size = Number.parseInt(litMatch[1], 10);
				const data = await this.reader.readExact(size);
				literals.push(data);
				const tail = await this.reader.readLine();
				if (tail) lines.push(tail);
			}
		}
	}

	async login(user: string, pass: string): Promise<void> {
		const res = await this.command(`LOGIN ${quoteImap(user)} ${quoteImap(pass)}`);
		if (res.status !== "OK") {
			if (res.text.includes("AUTHENTICATIONFAILED") || res.status === "NO") {
				throw new ImapAuthError(res.text || "IMAP authentication failed");
			}
			throw new Error(`IMAP LOGIN failed: ${res.text}`);
		}
	}

	async listFolders(): Promise<ImapFolder[]> {
		const res = await this.command('LIST "" "*"');
		if (res.status !== "OK") throw new Error(`IMAP LIST failed: ${res.text}`);

		const folders: ImapFolder[] = [];
		for (const line of res.lines) {
			const match = line.match(/^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.+)$/);
			if (!match) continue;
			const flags = match[1].split(/\s+/).filter(Boolean);
			let name = match[2].trim();
			if (name.startsWith('"') && name.endsWith('"')) {
				name = name.slice(1, -1).replace(/\\(["\\])/g, "$1");
			}
			const upperFlags = flags.map((f) => f.toUpperCase());
			let role: ImapFolder["role"] = "other";
			if (name.toUpperCase() === "INBOX") role = "inbox";
			else if (upperFlags.includes("\\SENT") || name === "Sent Messages" || name === "Sent") role = "sent";
			else if (upperFlags.includes("\\TRASH") || name === "Deleted Messages" || name === "Trash") role = "trash";
			else if (upperFlags.includes("\\DRAFTS") || name === "Drafts") role = "drafts";
			else if (upperFlags.includes("\\JUNK") || name === "Junk") role = "junk";
			folders.push({ name, flags, role });
		}
		return folders;
	}

	async select(folder: string): Promise<{ exists: number; uidNext: number; uidValidity: number }> {
		const res = await this.command(`SELECT ${quoteImap(folder)}`);
		if (res.status !== "OK") throw new Error(`IMAP SELECT ${folder} failed: ${res.text}`);
		let exists = 0;
		let uidNext = 0;
		let uidValidity = 0;
		for (const line of res.lines) {
			const eMatch = line.match(/^\* (\d+) EXISTS$/);
			if (eMatch) exists = Number.parseInt(eMatch[1], 10);
			const vMatch = line.match(/\[UIDVALIDITY (\d+)\]/);
			if (vMatch) uidValidity = Number.parseInt(vMatch[1], 10);
			const nMatch = line.match(/\[UIDNEXT (\d+)\]/);
			if (nMatch) uidNext = Number.parseInt(nMatch[1], 10);
		}
		return { exists, uidNext, uidValidity };
	}

	async fetchRecentHeaders(folder: string, limit = 50, beforeUid?: number): Promise<{ exists: number; items: MailHeaderItem[] }> {
		const { exists } = await this.select(folder);
		if (exists === 0) return { exists: 0, items: [] };

		let range: string;
		if (beforeUid && beforeUid > 1) {
			const startUid = Math.max(1, beforeUid - limit);
			range = `${startUid}:${beforeUid - 1}`;
		} else {
			const searchRes = await this.command("UID SEARCH ALL");
			if (searchRes.status !== "OK") throw new Error(`IMAP UID SEARCH failed: ${searchRes.text}`);
			const uids: number[] = [];
			for (const line of searchRes.lines) {
				if (line.startsWith("* SEARCH")) {
					for (const part of line.slice(8).trim().split(/\s+/)) {
						const n = Number.parseInt(part, 10);
						if (!Number.isNaN(n)) uids.push(n);
					}
				}
			}
			if (uids.length === 0) return { exists, items: [] };
			range = uids.slice(-limit).join(",");
		}

		const fetchRes = await this.command(
			`UID FETCH ${range} (UID FLAGS RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)])`,
		);
		if (fetchRes.status !== "OK") throw new Error(`IMAP UID FETCH headers failed: ${fetchRes.text}`);

		const items: MailHeaderItem[] = [];
		let litIdx = 0;
		for (const line of fetchRes.lines) {
			if (!line.startsWith("* ") || !line.includes("FETCH (")) continue;
			const uidMatch = line.match(/UID (\d+)/);
			if (!uidMatch) continue;
			const uid = Number.parseInt(uidMatch[1], 10);
			const sizeMatch = line.match(/RFC822\.SIZE (\d+)/);
			const size = sizeMatch ? Number.parseInt(sizeMatch[1], 10) : 0;
			const flagsMatch = line.match(/FLAGS \(([^)]*)\)/);
			const flags = flagsMatch ? flagsMatch[1].split(/\s+/).filter(Boolean) : [];
			const rawHeader = dec.decode(fetchRes.literals[litIdx++] ?? new Uint8Array(0));
			const hdr = parseHeaderFields(rawHeader);
			items.push({
				uid,
				flags,
				seen: flags.some((f) => f.toUpperCase() === "\\SEEN"),
				flagged: flags.some((f) => f.toUpperCase() === "\\FLAGGED"),
				size,
				date: hdr["date"] ?? "",
				subject: hdr["subject"] ?? "(无主题)",
				from: hdr["from"] ?? "",
				to: hdr["to"] ?? "",
				messageId: hdr["message-id"] ?? "",
			});
		}

		items.sort((a, b) => b.uid - a.uid);
		return { exists, items };
	}

	async fetchRawMessage(folder: string, uid: number): Promise<Uint8Array> {
		await this.select(folder);
		const res = await this.command(`UID FETCH ${uid} (BODY.PEEK[])`);
		if (res.status !== "OK" || res.literals.length === 0) {
			throw new Error(`IMAP UID FETCH raw ${uid} failed: ${res.text}`);
		}
		return res.literals[0];
	}

	async setFlags(folder: string, uid: number, flags: string[], mode: "add" | "remove"): Promise<void> {
		await this.select(folder);
		const op = mode === "add" ? "+FLAGS.SILENT" : "-FLAGS.SILENT";
		const res = await this.command(`UID STORE ${uid} ${op} (${flags.join(" ")})`);
		if (res.status !== "OK") throw new Error(`IMAP UID STORE failed: ${res.text}`);
	}

	async deleteMessage(folder: string, uid: number): Promise<void> {
		await this.setFlags(folder, uid, ["\\Deleted"], "add");
		const res = await this.command("EXPUNGE");
		if (res.status !== "OK") throw new Error(`IMAP EXPUNGE failed: ${res.text}`);
	}

	async appendMessage(folder: string, rawBytes: Uint8Array, flags = ["\\Seen"]): Promise<void> {
		const tag = this.nextTag();
		const header = `${tag} APPEND ${quoteImap(folder)} (${flags.join(" ")}) {${rawBytes.length}}\r\n`;
		await this.writer.write(enc.encode(header));
		const cont = await this.reader.readLine();
		if (!cont.startsWith("+")) {
			throw new Error(`IMAP APPEND continuation rejected: ${cont}`);
		}
		await this.writer.write(rawBytes);
		await this.writer.write(enc.encode("\r\n"));
		while (true) {
			const line = await this.reader.readLine();
			if (line.startsWith(`${tag} `)) {
				if (!line.startsWith(`${tag} OK`)) throw new Error(`IMAP APPEND failed: ${line}`);
				return;
			}
		}
	}

	async noop(): Promise<void> {
		const res = await this.command("NOOP");
		if (res.status !== "OK") throw new Error(`IMAP NOOP failed: ${res.text}`);
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		try {
			await this.writer.write(enc.encode(`${this.nextTag()} LOGOUT\r\n`));
		} catch {
			// ignore socket close errors
		}
		try {
			this.reader.close();
			this.writer.releaseLock();
			await this.socket.close();
		} catch {
			// ignore
		}
	}
}
