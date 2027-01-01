import {
	ArrowLeft,
	Copy,
	Download,
	Folder,
	Inbox,
	KeyRound,
	LogOut,
	Mail,
	Menu,
	PenSquare,
	Plus,
	RefreshCw,
	Reply,
	Search,
	Send,
	Star,
	Trash2,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImapFolder, MailAccountPublic, MailHeaderItem, MailProvider, WsServerMessage } from "../src/types.ts";
import { MailBody } from "./components/MailBody.tsx";
import { api, clearSession, getSavedSession, saveSession } from "./lib/api.ts";
import { restoreAccount, signOutAccount, startAccountLogin } from "./lib/oauth.ts";
import { usePwa } from "./lib/pwa.ts";
import { isOpfsAvailable, loadFolderHeaders, readRawMessage, removeLocalMessage, saveFolderHeaders, writeRawMessage } from "./opfs/store.ts";

const FOLDER_LABEL: Record<ImapFolder["role"], string> = {
	inbox: "收件箱",
	sent: "已发送",
	trash: "已删除",
	drafts: "草稿箱",
	junk: "垃圾邮件",
	other: "文件夹",
};

function formatDate(raw: string): string {
	if (!raw) return "";
	const d = new Date(raw);
	if (Number.isNaN(d.getTime())) return raw.slice(0, 16);
	const now = new Date();
	if (d.toDateString() === now.toDateString()) {
		return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
	}
	return d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

function displaySubject(subject: string): string {
	return subject.trim() ? subject : "(无主题)";
}

export function App() {
	const [session, setSession] = useState(getSavedSession);
	const [authBusy, setAuthBusy] = useState(false);

	const { canInstall, installApp, offline, updateReady, applyUpdate } = usePwa();
	const [opfsOk, setOpfsOk] = useState(true);
	const [wsReady, setWsReady] = useState(false);
	const [toast, setToast] = useState<string | null>(null);
	const [mobileView, setMobileView] = useState<"sidebar" | "list" | "detail">("list");

	const [accounts, setAccounts] = useState<MailAccountPublic[]>([]);
	const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
	const [folders, setFolders] = useState<ImapFolder[]>([]);
	const [selectedFolder, setSelectedFolder] = useState("INBOX");

	const [messages, setMessages] = useState<MailHeaderItem[]>([]);
	const [searchQuery, setSearchQuery] = useState("");
	const [syncing, setSyncing] = useState(false);

	const [selectedUid, setSelectedUid] = useState<number | null>(null);
	const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null);
	const [loadingBody, setLoadingBody] = useState(false);

	const [showAddAccount, setShowAddAccount] = useState(false);
	const [showCompose, setShowCompose] = useState(false);
	const [reauthAccountId, setReauthAccountId] = useState<string | null>(null);
	const [reauthPass, setReauthPass] = useState("");

	// Add account form
	const [provider, setProvider] = useState<MailProvider>("icloud");
	const [emailInput, setEmailInput] = useState("");
	const [displayNameInput, setDisplayNameInput] = useState("");
	const [authUserInput, setAuthUserInput] = useState("");
	const [appPassInput, setAppPassInput] = useState("");
	const [imapHostInput, setImapHostInput] = useState("imap.mail.me.com");
	const [imapPortInput, setImapPortInput] = useState("993");
	const [smtpHostInput, setSmtpHostInput] = useState("smtp.mail.me.com");
	const [smtpPortInput, setSmtpPortInput] = useState("465");
	const [addingAccount, setAddingAccount] = useState(false);

	// Compose form
	const [toInput, setToInput] = useState("");
	const [ccInput, setCcInput] = useState("");
	const [subjectInput, setSubjectInput] = useState("");
	const [bodyInput, setBodyInput] = useState("");
	const [replyToId, setReplyToId] = useState<string | undefined>(undefined);
	const [sending, setSending] = useState(false);

	const wsRef = useRef<WebSocket[]>([]);
	const selectedAccountIdRef = useRef(selectedAccountId);
	const selectedFolderRef = useRef(selectedFolder);
	selectedAccountIdRef.current = selectedAccountId;
	selectedFolderRef.current = selectedFolder;

	const notify = useCallback((msg: string) => {
		setToast(msg);
		setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 3500);
	}, []);

	const copyAddress = useCallback(
		async (email: string) => {
			try {
				await navigator.clipboard.writeText(email);
				notify("已复制地址");
			} catch {
				notify("复制失败");
			}
		},
		[notify],
	);

	useEffect(() => {
		isOpfsAvailable().then(setOpfsOk);
	}, []);

	const selectedAccount = useMemo(
		() => accounts.find((a) => a.id === selectedAccountId) ?? null,
		[accounts, selectedAccountId],
	);
	const isNative = selectedAccount?.provider === "caelune";

	const selectedMessage = useMemo(
		() => messages.find((m) => m.uid === selectedUid) ?? null,
		[messages, selectedUid],
	);

	const filteredMessages = useMemo(() => {
		const q = searchQuery.trim().toLowerCase();
		if (!q) return messages;
		return messages.filter(
			(m) =>
				m.subject.toLowerCase().includes(q) ||
				m.from.toLowerCase().includes(q) ||
				m.to.toLowerCase().includes(q),
		);
	}, [messages, searchQuery]);

	const refreshAccounts = useCallback(async () => {
		const res = await api.listAccounts();
		setAccounts(res.accounts);
		if (res.accounts.length > 0 && !res.accounts.some((a) => a.id === selectedAccountId)) {
			setSelectedAccountId(res.accounts[0].id);
		} else if (res.accounts.length === 0) {
			setSelectedAccountId(null);
			setShowAddAccount(true);
		}
	}, [selectedAccountId]);

	const syncFolder = useCallback(
		async (accountId: string, folder: string, beforeUid?: number) => {
			if (!session) return;
			setSyncing(true);
			try {
				const local = await loadFolderHeaders(session.username, accountId, folder);
				if (!beforeUid && local.length > 0) setMessages(local);
				if (offline) return;

				const res = await api.syncHeaders(accountId, folder, 50, beforeUid);
				const merged = beforeUid ? [...local, ...res.items] : [...res.items, ...local];
				await saveFolderHeaders(session.username, accountId, folder, merged);
				const fresh = await loadFolderHeaders(session.username, accountId, folder);
				setMessages(fresh);
			} catch (err) {
				notify(err instanceof Error ? err.message : "同步邮件失败");
			} finally {
				setSyncing(false);
			}
		},
		[notify, offline, session],
	);

	useEffect(() => {
		if (!session || offline) return;
		refreshAccounts().catch((err) => notify(err instanceof Error ? err.message : "加载账户失败"));
	}, [notify, offline, refreshAccounts, session]);

	useEffect(() => {
		if (!session || offline) return;
		const proto = location.protocol === "https:" ? "wss:" : "ws:";
		const token = encodeURIComponent(session.token);
		let openCount = 0;
		const sockets = ["/api/mail/ws", "/api/mail/ws/native"].map((path) => {
			const ws = new WebSocket(`${proto}//${location.host}${path}?token=${token}`);
			ws.onopen = () => {
				openCount += 1;
				setWsReady(true);
			};
			ws.onclose = () => {
				openCount -= 1;
				if (openCount <= 0) setWsReady(false);
			};
			ws.onmessage = (ev) => {
				try {
					const msg = JSON.parse(String(ev.data)) as WsServerMessage;
					if (msg.type === "new_mail") {
						notify("收到新邮件");
						if (msg.accountId === selectedAccountIdRef.current && msg.folder === selectedFolderRef.current) {
							void syncFolder(msg.accountId, msg.folder);
						}
					} else if (msg.type === "auth_error") {
						setReauthAccountId(msg.accountId);
						notify(msg.message);
					}
				} catch {
					// ignore
				}
			};
			return ws;
		});
		wsRef.current = sockets;
		const timer = setInterval(() => {
			for (const ws of sockets) {
				if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
			}
		}, 45_000);
		return () => {
			clearInterval(timer);
			for (const ws of sockets) ws.close();
			wsRef.current = [];
		};
	}, [notify, offline, session, syncFolder]);

	useEffect(() => {
		if (!session || !selectedAccountId) return;
		setSelectedUid(null);
		setRawBytes(null);
		setShowCompose(false);
		if (offline) {
			void syncFolder(selectedAccountId, "INBOX");
			setSelectedFolder("INBOX");
			return;
		}
		api
			.listFolders(selectedAccountId)
			.then((res) => {
				setFolders(res.folders);
				const inbox = res.folders.find((f) => f.role === "inbox")?.name || "INBOX";
				setSelectedFolder(inbox);
				return syncFolder(selectedAccountId, inbox);
			})
			.catch((err) => notify(err instanceof Error ? err.message : "加载文件夹失败"));
	}, [notify, offline, selectedAccountId, session, syncFolder]);

	const openMessage = async (item: MailHeaderItem) => {
		if (!session || !selectedAccountId) return;
		setSelectedUid(item.uid);
		setShowCompose(false);
		setMobileView("detail");
		setLoadingBody(true);
		try {
			let bytes = await readRawMessage(session.username, selectedAccountId, selectedFolder, item.uid);
			if (!bytes) {
				if (offline) throw new Error("离线模式下仅可阅读本地已缓存邮件");
				bytes = await api.fetchRaw(selectedAccountId, selectedFolder, item.uid);
				await writeRawMessage(session.username, selectedAccountId, selectedFolder, item.uid, bytes);
			}
			setRawBytes(bytes);
			if (!item.seen && !offline) {
				await api.setFlags(selectedAccountId, selectedFolder, item.uid, ["\\Seen"], "add");
				const updated = messages.map((m) => (m.uid === item.uid ? { ...m, seen: true } : m));
				setMessages(updated);
				await saveFolderHeaders(session.username, selectedAccountId, selectedFolder, updated);
			}
		} catch (err) {
			notify(err instanceof Error ? err.message : "读取正文失败");
		} finally {
			setLoadingBody(false);
		}
	};

	const toggleFlagged = async (item: MailHeaderItem) => {
		if (!session || !selectedAccountId) return;
		const next = !item.flagged;
		await api.setFlags(selectedAccountId, selectedFolder, item.uid, ["\\Flagged"], next ? "add" : "remove");
		const updated = messages.map((m) => (m.uid === item.uid ? { ...m, flagged: next } : m));
		setMessages(updated);
		await saveFolderHeaders(session.username, selectedAccountId, selectedFolder, updated);
	};

	const handleDelete = async (item: MailHeaderItem) => {
		if (!session || !selectedAccountId) return;
		await api.deleteMessage(selectedAccountId, selectedFolder, item.uid);
		await removeLocalMessage(session.username, selectedAccountId, selectedFolder, item.uid);
		setMessages((curr) => curr.filter((m) => m.uid !== item.uid));
		if (selectedUid === item.uid) {
			setSelectedUid(null);
			setRawBytes(null);
			setMobileView("list");
		}
		notify("已删除邮件");
	};

	useEffect(() => {
		void restoreAccount()
			.then((s) => {
				if (!s) return;
				saveSession(s.token, s.username);
				setSession(s);
			})
			.catch((err) => notify(err instanceof Error ? err.message : "登录失败"));
	}, [notify]);

	const handleProviderChange = (next: MailProvider) => {
		setProvider(next);
		if (next === "icloud") {
			setImapHostInput("imap.mail.me.com");
			setImapPortInput("993");
			setSmtpHostInput("smtp.mail.me.com");
			setSmtpPortInput("465");
		} else {
			setImapHostInput("");
			setImapPortInput("993");
			setSmtpHostInput("");
			setSmtpPortInput("465");
		}
	};

	const handleAddAccount = async (e: React.FormEvent) => {
		e.preventDefault();
		setAddingAccount(true);
		try {
			const res = await api.addAccount({
				provider,
				email: emailInput,
				displayName: displayNameInput || undefined,
				imapHost: imapHostInput,
				imapPort: Number(imapPortInput) || 993,
				smtpHost: smtpHostInput,
				smtpPort: Number(smtpPortInput) || 465,
				authUser: authUserInput || undefined,
				appPassword: appPassInput,
			});
			setAccounts((curr) => [...curr, res.account]);
			setSelectedAccountId(res.account.id);
			setShowAddAccount(false);
			setEmailInput("");
			setDisplayNameInput("");
			setAuthUserInput("");
			setAppPassInput("");
			notify("邮箱绑定成功");
		} catch (err) {
			notify(err instanceof Error ? err.message : "绑定邮箱失败");
		} finally {
			setAddingAccount(false);
		}
	};

	const handleSendMail = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!selectedAccountId || selectedAccount?.provider === "caelune") return;
		setSending(true);
		try {
			const to = toInput.split(",").map((s) => s.trim()).filter(Boolean);
			const cc = ccInput.split(",").map((s) => s.trim()).filter(Boolean);
			await api.sendMail({
				accountId: selectedAccountId,
				to,
				cc: cc.length ? cc : undefined,
				subject: subjectInput,
				text: bodyInput,
				inReplyTo: replyToId,
			});
			setShowCompose(false);
			setMobileView("list");
			setToInput("");
			setCcInput("");
			setSubjectInput("");
			setBodyInput("");
			setReplyToId(undefined);
			notify("邮件已发送");
		} catch (err) {
			notify(err instanceof Error ? err.message : "发送失败");
		} finally {
			setSending(false);
		}
	};

	if (!session) {
		return (
			<div className="flex h-full items-center justify-center bg-[#f4f5f7] p-4">
				<div className="w-full max-w-sm rounded-2xl bg-white p-7">
					<div className="mb-6 flex items-center gap-2.5">
						<div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#18181b] text-white">
							<Mail className="h-4 w-4" />
						</div>
						<div>
							<h1 className="text-base font-semibold text-[#18181b]">Caelune Mail</h1>
							<p className="text-xs text-[#71717a]">username@caelune.org 收信 也可绑定 iCloud</p>
						</div>
					</div>

					<button
						type="button"
						disabled={authBusy}
						onClick={() => {
							setAuthBusy(true);
							void startAccountLogin();
						}}
						className="mt-1 w-full rounded-xl bg-[#18181b] py-2.5 text-sm font-medium text-white transition hover:bg-[#27272a] disabled:opacity-50"
					>
						{authBusy ? "跳转中" : "使用 Caelune 账号登录"}
					</button>
				</div>
				{toast && (
					<div className="fixed bottom-5 right-5 rounded-xl bg-[#18181b] px-4 py-2.5 text-xs text-white">{toast}</div>
				)}
			</div>
		);
	}

	const oldestUid = messages.length > 0 ? messages[messages.length - 1].uid : undefined;

	return (
		<div className="flex h-full flex-col bg-[#f4f5f7]">
			{/* Top Bar */}
			<header className="flex h-12 shrink-0 items-center justify-between bg-white px-3 md:px-4">
				<div className="flex items-center gap-2 md:gap-3">
					<button
						type="button"
						onClick={() => setMobileView((v) => (v === "sidebar" ? "list" : "sidebar"))}
						className="rounded-lg p-1.5 text-[#52525b] hover:bg-[#f4f5f7] md:hidden"
						title="切换菜单"
					>
						<Menu className="h-4 w-4" />
					</button>
					<div className="flex items-center gap-2 font-semibold text-[#18181b]">
						<Mail className="h-4 w-4" />
						<span className="text-sm">Caelune Mail</span>
					</div>
					<span
						className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
							offline ? "bg-[#fee2e2] text-[#991b1b]" : wsReady ? "bg-[#dcfce7] text-[#166534]" : "bg-[#f4f5f7] text-[#71717a]"
						}`}
					>
						{offline ? "离线模式" : wsReady ? "实时在线" : "连接中"}
					</span>
					<span className={`hidden rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline-block ${opfsOk ? "bg-[#dbeafe] text-[#1e40af]" : "bg-[#fef3c7] text-[#92400e]"}`}>
						{opfsOk ? "OPFS 本地存储" : "内存模式"}
					</span>
				</div>
				<div className="flex items-center gap-2">
					{updateReady && (
						<button
							type="button"
							onClick={applyUpdate}
							className="rounded-lg bg-[#dbeafe] px-2.5 py-1.5 text-xs font-medium text-[#1e40af] hover:bg-[#bfdbfe]"
						>
							更新版本
						</button>
					)}
					{canInstall && (
						<button
							type="button"
							onClick={() => void installApp()}
							className="inline-flex items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#27272a]"
						>
							<Download className="h-3.5 w-3.5" />
							<span className="hidden sm:inline">安装应用</span>
						</button>
					)}
					<span className="hidden text-xs text-[#71717a] sm:inline">{session.username}</span>
					<button
						type="button"
						onClick={() => {
							clearSession();
							void signOutAccount();
							setSession(null);
						}}
						className="inline-flex items-center gap-1 rounded-lg bg-[#f4f5f7] px-2.5 py-1.5 text-xs text-[#52525b] hover:bg-[#e4e4e7]"
					>
						<LogOut className="h-3.5 w-3.5" />
						<span className="hidden sm:inline">退出</span>
					</button>
				</div>
			</header>

			{/* Main 3-Pane Responsive Layout */}
			<div className="grid min-h-0 flex-1 grid-cols-1 gap-2 p-2 md:grid-cols-[220px_320px_1fr]">
				{/* Left Sidebar */}
				<aside className={`${mobileView === "sidebar" ? "flex" : "hidden"} min-h-0 flex-col gap-3 rounded-2xl bg-white p-3 md:flex`}>
					{isNative ? (
						<button
							type="button"
							onClick={() => selectedAccount && void copyAddress(selectedAccount.email)}
							className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#18181b] py-2.5 text-xs font-medium text-white transition hover:bg-[#27272a]"
						>
							<Copy className="h-3.5 w-3.5" />
							<span>复制地址</span>
						</button>
					) : (
						<button
							type="button"
							disabled={!selectedAccount || offline}
							onClick={() => {
								setShowCompose(true);
								setReplyToId(undefined);
								setToInput("");
								setCcInput("");
								setSubjectInput("");
								setBodyInput("");
								setMobileView("detail");
							}}
							className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#18181b] py-2.5 text-xs font-medium text-white transition hover:bg-[#27272a] disabled:opacity-40"
						>
							<PenSquare className="h-3.5 w-3.5" />
							<span>写邮件</span>
						</button>
					)}

					<div>
						<div className="mb-1.5 flex items-center justify-between px-1.5">
							<span className="text-[11px] font-medium text-[#71717a]">邮箱账户</span>
							<button
								type="button"
								onClick={() => setShowAddAccount(true)}
								className="rounded-md p-1 text-[#52525b] hover:bg-[#f4f5f7]"
								title="添加邮箱"
							>
								<Plus className="h-3.5 w-3.5" />
							</button>
						</div>
						<div className="flex flex-col gap-1">
							{accounts.map((acc) => (
								<div
									key={acc.id}
									onClick={() => {
										setSelectedAccountId(acc.id);
										setMobileView("list");
									}}
									className={`group flex cursor-pointer items-center justify-between rounded-xl px-2.5 py-2 text-xs transition ${selectedAccountId === acc.id ? "bg-[#f4f5f7] font-medium text-[#18181b]" : "text-[#52525b] hover:bg-[#fafafa]"}`}
								>
									<span className="min-w-0 flex-1 truncate">
										{acc.email}
										{acc.provider === "caelune" ? (
											<span className="ml-1.5 text-[10px] font-normal text-[#a1a1aa]">仅收信</span>
										) : null}
									</span>
									{acc.provider === "caelune" ? null : (
										<button
											type="button"
											onClick={(e) => {
												e.stopPropagation();
												api.removeAccount(acc.id).then(refreshAccounts);
											}}
											className="hidden rounded p-0.5 text-[#a1a1aa] hover:text-[#dc2626] group-hover:block"
										>
											<X className="h-3 w-3" />
										</button>
									)}
								</div>
							))}
						</div>
					</div>

					<div className="min-h-0 flex-1 overflow-y-auto">
						<div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#71717a]">文件夹</div>
						<div className="flex flex-col gap-1">
							{folders.map((f) => {
								const active = selectedFolder === f.name;
								const Icon = f.role === "inbox" ? Inbox : f.role === "sent" ? Send : f.role === "trash" ? Trash2 : Folder;
								return (
									<button
										key={f.name}
										type="button"
										onClick={() => {
											setSelectedFolder(f.name);
											setSelectedUid(null);
											setRawBytes(null);
											setMobileView("list");
											if (selectedAccountId) void syncFolder(selectedAccountId, f.name);
										}}
										className={`flex items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition ${active ? "bg-[#18181b] font-medium text-white" : "text-[#52525b] hover:bg-[#f4f5f7]"}`}
									>
										<Icon className="h-3.5 w-3.5 shrink-0" />
										<span className="truncate">{f.role === "other" ? f.name : FOLDER_LABEL[f.role]}</span>
									</button>
								);
							})}
						</div>
					</div>
				</aside>

				{/* Middle Mail List */}
				<section className={`${mobileView === "list" ? "flex" : "hidden"} min-h-0 flex-col rounded-2xl bg-white md:flex`}>
					<div className="flex items-center gap-2 p-3">
						<div className="flex flex-1 items-center gap-2 rounded-xl bg-[#f4f5f7] px-3 py-1.5">
							<Search className="h-3.5 w-3.5 text-[#71717a]" />
							<input
								type="text"
								value={searchQuery}
								onChange={(e) => setSearchQuery(e.target.value)}
								placeholder="搜索本地已缓存邮件"
								className="w-full bg-transparent text-xs outline-none"
							/>
						</div>
						<button
							type="button"
							disabled={!selectedAccountId || syncing || offline}
							onClick={() => selectedAccountId && void syncFolder(selectedAccountId, selectedFolder)}
							className="rounded-xl bg-[#f4f5f7] p-2 text-[#52525b] transition hover:bg-[#e4e4e7] disabled:opacity-40"
						>
							<RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
						</button>
					</div>

					<div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
						{filteredMessages.length === 0 ? (
							<div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
								<p className="text-xs text-[#a1a1aa]">{searchQuery.trim() ? "没有匹配的邮件" : "暂无邮件"}</p>
								{isNative && selectedAccount && !searchQuery.trim() ? (
									<>
										<p className="text-xs text-[#52525b]">{selectedAccount.email}</p>
										<button
											type="button"
											onClick={() => void copyAddress(selectedAccount.email)}
											className="inline-flex items-center gap-1 rounded-lg bg-[#f4f5f7] px-2.5 py-1.5 text-[11px] text-[#52525b] hover:bg-[#e4e4e7]"
										>
											<Copy className="h-3 w-3" />
											复制地址
										</button>
										<p className="text-[11px] text-[#a1a1aa]">别人发到这个地址即可在此阅读</p>
									</>
								) : null}
							</div>
						) : (
							<div className="flex flex-col gap-1">
								{filteredMessages.map((item) => {
									const active = item.uid === selectedUid;
									return (
										<div
											key={item.uid}
											onClick={() => void openMessage(item)}
											className={`cursor-pointer rounded-xl px-3 py-2.5 transition ${active ? "bg-[#eef2ff]" : "hover:bg-[#f4f5f7]"}`}
										>
											<div className="mb-1 flex items-center justify-between gap-2">
												<span className={`truncate text-xs ${item.seen ? "text-[#52525b]" : "font-semibold text-[#18181b]"}`}>
													{item.from || "未知发件人"}
												</span>
												<span className="shrink-0 text-[11px] text-[#a1a1aa]">{formatDate(item.date)}</span>
											</div>
											<div className="flex items-center justify-between gap-2">
												<span className={`truncate text-xs ${item.seen ? "text-[#71717a]" : "font-medium text-[#18181b]"}`}>
													{displaySubject(item.subject)}
												</span>
												{item.flagged && <Star className="h-3 w-3 shrink-0 fill-[#f59e0b] text-[#f59e0b]" />}
											</div>
										</div>
									);
								})}
								{oldestUid && oldestUid > 1 && !offline && (
									<button
										type="button"
										disabled={syncing}
										onClick={() => selectedAccountId && void syncFolder(selectedAccountId, selectedFolder, oldestUid)}
										className="mt-2 rounded-xl bg-[#f4f5f7] py-2 text-xs text-[#52525b] hover:bg-[#e4e4e7]"
									>
										加载更早邮件
									</button>
								)}
							</div>
						)}
					</div>
				</section>

				{/* Right Reading / Compose Pane */}
				<main className={`${mobileView === "detail" ? "flex" : "hidden"} min-h-0 flex-col rounded-2xl bg-white p-4 md:flex md:p-5`}>
					{showCompose ? (
						<form onSubmit={handleSendMail} className="flex h-full flex-col gap-3">
							<div className="flex items-center justify-between">
								<div className="flex items-center gap-2">
									<button
										type="button"
										onClick={() => {
											setShowCompose(false);
											setMobileView("list");
										}}
										className="rounded-lg p-1 text-[#71717a] hover:bg-[#f4f5f7] md:hidden"
									>
										<ArrowLeft className="h-4 w-4" />
									</button>
									<h2 className="text-sm font-semibold text-[#18181b]">撰写邮件</h2>
								</div>
								<button
									type="button"
									onClick={() => {
										setShowCompose(false);
										setMobileView("list");
									}}
									className="hidden rounded-lg p-1 text-[#71717a] hover:bg-[#f4f5f7] md:block"
								>
									<X className="h-4 w-4" />
								</button>
							</div>
							<input
								type="text"
								required
								value={toInput}
								onChange={(e) => setToInput(e.target.value)}
								placeholder="收件人 多个用英文逗号分隔"
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>
							<input
								type="text"
								value={ccInput}
								onChange={(e) => setCcInput(e.target.value)}
								placeholder="抄送 可选"
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>
							<input
								type="text"
								required
								value={subjectInput}
								onChange={(e) => setSubjectInput(e.target.value)}
								placeholder="主题"
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>
							<textarea
								required
								value={bodyInput}
								onChange={(e) => setBodyInput(e.target.value)}
								placeholder="输入正文内容"
								className="min-h-0 flex-1 resize-none rounded-xl bg-[#f4f5f7] p-3.5 text-sm outline-none"
							/>
							<div className="flex justify-end">
								<button
									type="submit"
									disabled={sending || offline}
									className="inline-flex items-center gap-2 rounded-xl bg-[#18181b] px-5 py-2 text-xs font-medium text-white hover:bg-[#27272a] disabled:opacity-50"
								>
									<Send className="h-3.5 w-3.5" />
									<span>{sending ? "发送中" : "发送"}</span>
								</button>
							</div>
						</form>
					) : selectedMessage ? (
						<div className="flex min-h-0 flex-1 flex-col gap-4">
							<div className="flex items-start justify-between gap-4">
								<div className="flex items-start gap-2">
									<button
										type="button"
										onClick={() => setMobileView("list")}
										className="mt-0.5 rounded-lg p-1 text-[#71717a] hover:bg-[#f4f5f7] md:hidden"
									>
										<ArrowLeft className="h-4 w-4" />
									</button>
									<div>
										<h2 className="text-base font-semibold text-[#18181b]">{displaySubject(selectedMessage.subject)}</h2>
										<div className="mt-1 text-xs text-[#71717a]">
											<span>{selectedMessage.from}</span>
											<span className="mx-2">·</span>
											<span>{selectedMessage.date}</span>
										</div>
									</div>
								</div>
								<div className="flex items-center gap-1.5">
									{isNative ? null : (
										<button
											type="button"
											disabled={offline}
											onClick={() => {
												setShowCompose(true);
												setToInput(selectedMessage.from);
												setSubjectInput(selectedMessage.subject.startsWith("Re:") ? selectedMessage.subject : `Re: ${selectedMessage.subject}`);
												setReplyToId(selectedMessage.messageId || undefined);
												setBodyInput("");
											}}
											className="rounded-xl bg-[#f4f5f7] p-2 text-[#52525b] hover:bg-[#e4e4e7] disabled:opacity-40"
											title="回复"
										>
											<Reply className="h-4 w-4" />
										</button>
									)}
									<button
										type="button"
										disabled={offline}
										onClick={() => void toggleFlagged(selectedMessage)}
										className="rounded-xl bg-[#f4f5f7] p-2 text-[#52525b] hover:bg-[#e4e4e7] disabled:opacity-40"
										title="星标"
									>
										<Star className={`h-4 w-4 ${selectedMessage.flagged ? "fill-[#f59e0b] text-[#f59e0b]" : ""}`} />
									</button>
									<button
										type="button"
										disabled={offline}
										onClick={() => void handleDelete(selectedMessage)}
										className="rounded-xl bg-[#f4f5f7] p-2 text-[#dc2626] hover:bg-[#fee2e2] disabled:opacity-40"
										title="删除"
									>
										<Trash2 className="h-4 w-4" />
									</button>
								</div>
							</div>

							<div className="min-h-0 flex-1 overflow-y-auto">
								{loadingBody ? (
									<div className="py-12 text-center text-xs text-[#71717a]">正在加载正文</div>
								) : rawBytes ? (
									<MailBody rawBytes={rawBytes} />
								) : null}
							</div>
						</div>
					) : (
						<div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[#a1a1aa]">
							{isNative && selectedAccount ? (
								<>
									<span>发信到 {selectedAccount.email} 即可在此阅读</span>
									<button
										type="button"
										onClick={() => void copyAddress(selectedAccount.email)}
										className="inline-flex items-center gap-1 rounded-lg bg-[#f4f5f7] px-2.5 py-1.5 text-[11px] text-[#52525b] hover:bg-[#e4e4e7]"
									>
										<Copy className="h-3 w-3" />
										复制地址
									</button>
								</>
							) : (
								<span>选择一封邮件开始阅读</span>
							)}
						</div>
					)}
				</main>
			</div>

			{/* Add Account Modal */}
			{showAddAccount && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
					<div className="w-full max-w-md rounded-2xl bg-white p-6">
						<div className="mb-4 flex items-center justify-between">
							<h3 className="text-sm font-semibold text-[#18181b]">添加邮箱账户</h3>
							<button type="button" onClick={() => setShowAddAccount(false)} className="rounded-lg p-1 text-[#71717a] hover:bg-[#f4f5f7]">
								<X className="h-4 w-4" />
							</button>
						</div>

						<div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-[#f4f5f7] p-1">
							<button
								type="button"
								onClick={() => handleProviderChange("icloud")}
								className={`rounded-lg py-1.5 text-xs font-medium ${provider === "icloud" ? "bg-white text-[#18181b]" : "text-[#71717a]"}`}
							>
								iCloud Mail
							</button>
							<button
								type="button"
								onClick={() => handleProviderChange("custom")}
								className={`rounded-lg py-1.5 text-xs font-medium ${provider === "custom" ? "bg-white text-[#18181b]" : "text-[#71717a]"}`}
							>
								自定义 IMAP
							</button>
						</div>

						<form onSubmit={handleAddAccount} className="flex flex-col gap-2.5">
							<input
								type="email"
								required
								value={emailInput}
								onChange={(e) => setEmailInput(e.target.value)}
								placeholder="发件邮箱地址"
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>
							{provider === "icloud" && (
								<input
									type="email"
									value={authUserInput}
									onChange={(e) => setAuthUserInput(e.target.value)}
									placeholder="主 Apple ID 邮箱 使用自定义域名或别名时必填"
									className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
								/>
							)}
							<input
								type="text"
								value={displayNameInput}
								onChange={(e) => setDisplayNameInput(e.target.value)}
								placeholder="发件人显示名称 可选"
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>
							<input
								type="password"
								required
								value={appPassInput}
								onChange={(e) => setAppPassInput(e.target.value)}
								placeholder={provider === "icloud" ? "16 位 App 专用密码" : "邮箱授权码或专用密码"}
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>

							{provider === "custom" && (
								<div className="grid grid-cols-2 gap-2">
									<input
										type="text"
										required
										value={imapHostInput}
										onChange={(e) => setImapHostInput(e.target.value)}
										placeholder="IMAP 主机"
										className="rounded-xl bg-[#f4f5f7] px-3 py-2 text-xs outline-none"
									/>
									<input
										type="number"
										required
										value={imapPortInput}
										onChange={(e) => setImapPortInput(e.target.value)}
										placeholder="IMAP 端口"
										className="rounded-xl bg-[#f4f5f7] px-3 py-2 text-xs outline-none"
									/>
									<input
										type="text"
										required
										value={smtpHostInput}
										onChange={(e) => setSmtpHostInput(e.target.value)}
										placeholder="SMTP 主机"
										className="rounded-xl bg-[#f4f5f7] px-3 py-2 text-xs outline-none"
									/>
									<input
										type="number"
										required
										value={smtpPortInput}
										onChange={(e) => setSmtpPortInput(e.target.value)}
										placeholder="SMTP 端口"
										className="rounded-xl bg-[#f4f5f7] px-3 py-2 text-xs outline-none"
									/>
								</div>
							)}

							<button
								type="submit"
								disabled={addingAccount}
								className="mt-2 rounded-xl bg-[#18181b] py-2.5 text-sm font-medium text-white hover:bg-[#27272a] disabled:opacity-50"
							>
								{addingAccount ? "正在验证连接" : "验证并绑定"}
							</button>
						</form>
					</div>
				</div>
			)}

			{/* Re-auth Modal when App Password revoked */}
			{reauthAccountId && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
					<div className="w-full max-w-sm rounded-2xl bg-white p-6">
						<div className="mb-3 flex items-center gap-2 text-[#18181b]">
							<KeyRound className="h-4 w-4" />
							<h3 className="text-sm font-semibold">更新专用密码</h3>
						</div>
						<p className="mb-4 text-xs text-[#71717a]">当前邮箱认证已失效 请输入新的专用密码恢复同步</p>
						<form
							onSubmit={async (e) => {
								e.preventDefault();
								try {
									await api.updatePassword(reauthAccountId, reauthPass);
									setReauthAccountId(null);
									setReauthPass("");
									notify("专用密码已更新");
								} catch (err) {
									notify(err instanceof Error ? err.message : "验证失败");
								}
							}}
							className="flex flex-col gap-3"
						>
							<input
								type="password"
								required
								value={reauthPass}
								onChange={(e) => setReauthPass(e.target.value)}
								placeholder="输入新的专用密码"
								className="rounded-xl bg-[#f4f5f7] px-3.5 py-2 text-sm outline-none"
							/>
							<div className="flex justify-end gap-2">
								<button type="button" onClick={() => setReauthAccountId(null)} className="rounded-xl bg-[#f4f5f7] px-4 py-2 text-xs text-[#52525b]">
									取消
								</button>
								<button type="submit" className="rounded-xl bg-[#18181b] px-4 py-2 text-xs font-medium text-white">
									保存
								</button>
							</div>
						</form>
					</div>
				</div>
			)}

			{toast && (
				<div className="fixed bottom-5 right-5 z-50 rounded-xl bg-[#18181b] px-4 py-2.5 text-xs text-white">{toast}</div>
			)}
		</div>
	);
}
