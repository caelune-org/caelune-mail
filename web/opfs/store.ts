import type { MailHeaderItem } from "../../src/types.ts";

const memoryFiles = new Map<string, Uint8Array>();

function safeSegment(input: string): string {
	return input.replace(/[^a-zA-Z0-9._-]/g, "_");
}

async function getFolderDir(userKey: string, accountId: string, folder: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
	if (typeof navigator === "undefined" || !("storage" in navigator) || !navigator.storage.getDirectory) {
		return null;
	}
	try {
		const root = await navigator.storage.getDirectory();
		const appDir = await root.getDirectoryHandle("caelune-mail", { create });
		const userDir = await appDir.getDirectoryHandle(safeSegment(userKey), { create });
		const accDir = await userDir.getDirectoryHandle(safeSegment(accountId), { create });
		return await accDir.getDirectoryHandle(safeSegment(folder), { create });
	} catch {
		return null;
	}
}

export async function isOpfsAvailable(): Promise<boolean> {
	if (typeof navigator === "undefined" || !("storage" in navigator) || !navigator.storage.getDirectory) {
		return false;
	}
	try {
		await navigator.storage.getDirectory();
		return true;
	} catch {
		return false;
	}
}

export async function loadFolderHeaders(userKey: string, accountId: string, folder: string): Promise<MailHeaderItem[]> {
	const memKey = `${userKey}/${accountId}/${folder}/index.json`;
	const dir = await getFolderDir(userKey, accountId, folder, false);
	if (!dir) {
		const raw = memoryFiles.get(memKey);
		return raw ? (JSON.parse(new TextDecoder().decode(raw)) as MailHeaderItem[]) : [];
	}
	try {
		const handle = await dir.getFileHandle("index.json");
		const file = await handle.getFile();
		const text = await file.text();
		return JSON.parse(text) as MailHeaderItem[];
	} catch {
		return [];
	}
}

export async function saveFolderHeaders(userKey: string, accountId: string, folder: string, items: MailHeaderItem[]): Promise<void> {
	const merged = new Map<number, MailHeaderItem>();
	for (const item of items) merged.set(item.uid, item);
	const sorted = [...merged.values()].sort((a, b) => b.uid - a.uid);
	const bytes = new TextEncoder().encode(JSON.stringify(sorted));

	const memKey = `${userKey}/${accountId}/${folder}/index.json`;
	const dir = await getFolderDir(userKey, accountId, folder, true);
	if (!dir) {
		memoryFiles.set(memKey, bytes);
		return;
	}
	const handle = await dir.getFileHandle("index.json", { create: true });
	const writable = await handle.createWritable();
	await writable.write(bytes as BufferSource);
	await writable.close();
}

export async function readRawMessage(userKey: string, accountId: string, folder: string, uid: number): Promise<Uint8Array | null> {
	const memKey = `${userKey}/${accountId}/${folder}/${uid}.eml`;
	const dir = await getFolderDir(userKey, accountId, folder, false);
	if (!dir) return memoryFiles.get(memKey) ?? null;
	try {
		const handle = await dir.getFileHandle(`${uid}.eml`);
		const file = await handle.getFile();
		return new Uint8Array(await file.arrayBuffer());
	} catch {
		return null;
	}
}

export async function writeRawMessage(userKey: string, accountId: string, folder: string, uid: number, data: Uint8Array): Promise<void> {
	const memKey = `${userKey}/${accountId}/${folder}/${uid}.eml`;
	const dir = await getFolderDir(userKey, accountId, folder, true);
	if (!dir) {
		memoryFiles.set(memKey, data);
		return;
	}
	const handle = await dir.getFileHandle(`${uid}.eml`, { create: true });
	const writable = await handle.createWritable();
	await writable.write(data as BufferSource);
	await writable.close();
}

export async function removeLocalMessage(userKey: string, accountId: string, folder: string, uid: number): Promise<void> {
	const existing = await loadFolderHeaders(userKey, accountId, folder);
	await saveFolderHeaders(
		userKey,
		accountId,
		folder,
		existing.filter((m) => m.uid !== uid),
	);
	const dir = await getFolderDir(userKey, accountId, folder, false);
	if (dir) {
		try {
			await dir.removeEntry(`${uid}.eml`);
		} catch {
			// ignore missing file
		}
	} else {
		memoryFiles.delete(`${userKey}/${accountId}/${folder}/${uid}.eml`);
	}
}
