import { connect } from "cloudflare:sockets";
import type { SendMailPayload } from "./types.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(text: string): string {
	const bytes = enc.encode(text);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin);
}

function encodeSubject(subject: string): string {
	if (/^[\x20-\x7e]*$/.test(subject)) return subject;
	return `=?UTF-8?B?${toBase64(subject)}?=`;
}

export function buildRfc5322Message(fromEmail: string, fromName: string, payload: SendMailPayload): Uint8Array {
	const boundary = `caelune_${crypto.randomUUID().replace(/-/g, "")}`;
	const msgId = `<${crypto.randomUUID()}@${fromEmail.split("@")[1] ?? "caelune.org"}>`;
	const fromHeader = fromName ? `${encodeSubject(fromName)} <${fromEmail}>` : fromEmail;
	const headers = [
		`From: ${fromHeader}`,
		`To: ${payload.to.join(", ")}`,
		...(payload.cc?.length ? [`Cc: ${payload.cc.join(", ")}`] : []),
		`Subject: ${encodeSubject(payload.subject)}`,
		`Date: ${new Date().toUTCString()}`,
		`Message-ID: ${msgId}`,
		...(payload.inReplyTo ? [`In-Reply-To: ${payload.inReplyTo}`, `References: ${payload.inReplyTo}`] : []),
		"MIME-Version: 1.0",
	];

	let body: string;
	if (payload.html) {
		headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
		body = [
			`--${boundary}`,
			'Content-Type: text/plain; charset="UTF-8"',
			"Content-Transfer-Encoding: base64",
			"",
			toBase64(payload.text),
			`--${boundary}`,
			'Content-Type: text/html; charset="UTF-8"',
			"Content-Transfer-Encoding: base64",
			"",
			toBase64(payload.html),
			`--${boundary}--`,
		].join("\r\n");
	} else {
		headers.push('Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64");
		body = toBase64(payload.text);
	}

	return enc.encode(`${headers.join("\r\n")}\r\n\r\n${body}\r\n`);
}

class SmtpLineReader {
	private reader: ReadableStreamDefaultReader<Uint8Array>;
	private buf = "";

	constructor(readable: ReadableStream<Uint8Array>) {
		this.reader = readable.getReader();
	}

	async readResponse(): Promise<{ code: number; text: string }> {
		const lines: string[] = [];
		while (true) {
			const idx = this.buf.indexOf("\r\n");
			if (idx >= 0) {
				const line = this.buf.slice(0, idx);
				this.buf = this.buf.slice(idx + 2);
				lines.push(line);
				if (line.length >= 4 && line[3] === " ") {
					return { code: Number.parseInt(line.slice(0, 3), 10), text: lines.join("\n") };
				}
				continue;
			}
			const { value, done } = await this.reader.read();
			if (done || !value) throw new Error("SMTP connection closed unexpectedly");
			this.buf += dec.decode(value, { stream: true });
		}
	}

	release(): void {
		this.reader.releaseLock();
	}
}

export async function sendSmtpMail(opts: {
	host: string;
	port: number;
	authUser: string;
	appPassword: string;
	fromEmail: string;
	recipients: string[];
	rawMessage: Uint8Array;
}): Promise<void> {
	const useStartTls = opts.port === 587;
	let socket = connect(
		{ hostname: opts.host, port: opts.port },
		{ secureTransport: useStartTls ? "starttls" : "on", allowHalfOpen: false },
	);

	let reader = new SmtpLineReader(socket.readable);
	let writer = socket.writable.getWriter();

	const expect = async (expectedPrefix: number) => {
		const res = await reader.readResponse();
		if (Math.floor(res.code / 100) !== expectedPrefix) {
			throw new Error(`SMTP error ${res.code}: ${res.text}`);
		}
		return res;
	};

	const sendCmd = async (line: string, expectedPrefix: number) => {
		await writer.write(enc.encode(`${line}\r\n`));
		return expect(expectedPrefix);
	};

	try {
		await expect(2);
		await sendCmd("EHLO caelune.org", 2);

		if (useStartTls) {
			await sendCmd("STARTTLS", 2);
			reader.release();
			writer.releaseLock();
			socket = socket.startTls();
			reader = new SmtpLineReader(socket.readable);
			writer = socket.writable.getWriter();
			await sendCmd("EHLO caelune.org", 2);
		}

		await sendCmd("AUTH LOGIN", 3);
		await sendCmd(toBase64(opts.authUser), 3);
		await sendCmd(toBase64(opts.appPassword), 2);

		await sendCmd(`MAIL FROM:<${opts.fromEmail}>`, 2);
		for (const rcpt of opts.recipients) {
			await sendCmd(`RCPT TO:<${rcpt.trim()}>`, 2);
		}
		await sendCmd("DATA", 3);

		const rawText = dec.decode(opts.rawMessage).replace(/\r\n\./g, "\r\n..");
		const dataPayload = rawText.endsWith("\r\n") ? `${rawText}.\r\n` : `${rawText}\r\n.\r\n`;
		await writer.write(enc.encode(dataPayload));
		await expect(2);

		await sendCmd("QUIT", 2);
	} finally {
		try {
			reader.release();
			writer.releaseLock();
			await socket.close();
		} catch {
			// ignore
		}
	}
}
