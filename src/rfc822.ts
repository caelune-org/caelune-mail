function decodeBytes(bytes: Uint8Array, charset: string): string {
	try {
		return new TextDecoder(charset || "utf-8").decode(bytes);
	} catch {
		return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
	}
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
					} else out.push(raw.charCodeAt(i));
				}
				bytes = Uint8Array.from(out);
			}
			return decodeBytes(bytes, charset);
		} catch {
			return data;
		}
	});
}

export function parseRfc822Headers(raw: Uint8Array): {
	date: string;
	subject: string;
	from: string;
	to: string;
	messageId: string;
} {
	const text = new TextDecoder("utf-8", { fatal: false }).decode(raw.subarray(0, Math.min(raw.length, 64 * 1024)));
	const split = text.search(/\r\n\r\n|\n\n/);
	const head = split >= 0 ? text.slice(0, split) : text;
	const unfolded = head.replace(/\r\n[ \t]/g, " ").replace(/\n[ \t]/g, " ");
	const map = new Map<string, string>();
	for (const line of unfolded.split(/\r\n|\n/)) {
		const idx = line.indexOf(":");
		if (idx < 1) continue;
		const key = line.slice(0, idx).trim().toLowerCase();
		const value = line.slice(idx + 1).trim();
		if (!map.has(key)) map.set(key, value);
	}
	const get = (name: string) => decodeMimeWords(map.get(name) ?? "").trim();
	return {
		date: get("date"),
		subject: get("subject"),
		from: get("from"),
		to: get("to"),
		messageId: get("message-id"),
	};
}
