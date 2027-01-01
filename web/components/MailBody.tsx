import DOMPurify from "dompurify";
import { Paperclip } from "lucide-react";
import PostalMime, { type Email } from "postal-mime";
import { useEffect, useState } from "react";

interface Props {
	rawBytes: Uint8Array;
}

export function MailBody({ rawBytes }: Props) {
	const [parsed, setParsed] = useState<Email | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		setError(null);
		setParsed(null);
		const parser = new PostalMime();
		parser
			.parse(rawBytes)
			.then((email) => {
				if (!cancelled) setParsed(email);
			})
			.catch((err) => {
				if (!cancelled) setError(err instanceof Error ? err.message : "解析邮件失败");
			});
		return () => {
			cancelled = true;
		};
	}, [rawBytes]);

	if (error) {
		return <div className="rounded-xl bg-[#fee2e2] px-4 py-3 text-sm text-[#991b1b]">{error}</div>;
	}

	if (!parsed) {
		return <div className="py-10 text-center text-sm text-[#71717a]">正在解析邮件内容</div>;
	}

	const sanitizedHtml = parsed.html
		? DOMPurify.sanitize(parsed.html, {
				FORBID_TAGS: ["script", "style", "iframe", "object", "embed"],
				FORBID_ATTR: ["onerror", "onload", "onclick"],
			})
		: null;

	const srcDoc = sanitizedHtml
		? `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:8px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.65;color:#18181b;word-break:break-word;}img{max-width:100%;height:auto;}a{color:#2563eb;}</style></head><body>${sanitizedHtml}</body></html>`
		: null;

	const downloadAttachment = (att: NonNullable<Email["attachments"]>[number]) => {
		const content = typeof att.content === "string" ? new TextEncoder().encode(att.content) : att.content;
		const blob = new Blob([content as BlobPart], { type: att.mimeType || "application/octet-stream" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = att.filename || "attachment";
		a.click();
		URL.revokeObjectURL(url);
	};

	return (
		<div className="flex flex-col gap-4">
			{parsed.attachments && parsed.attachments.length > 0 && (
				<div className="flex flex-wrap gap-2 rounded-xl bg-[#f4f5f7] p-3">
					{parsed.attachments.map((att, idx) => (
						<button
							key={`${att.filename ?? "file"}-${idx}`}
							type="button"
							onClick={() => downloadAttachment(att)}
							className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-[#27272a] transition hover:bg-[#e4e4e7]"
						>
							<Paperclip className="h-3.5 w-3.5 text-[#52525b]" />
							<span>{att.filename || "未命名附件"}</span>
						</button>
					))}
				</div>
			)}

			{srcDoc ? (
				<iframe
					title="mail-content"
					sandbox="allow-popups"
					srcDoc={srcDoc}
					className="min-h-[420px] w-full flex-1 rounded-xl bg-white"
				/>
			) : (
				<pre className="whitespace-pre-wrap break-words rounded-xl bg-[#fafafa] p-4 font-sans text-sm leading-relaxed text-[#27272a]">
					{parsed.text || "无正文内容"}
				</pre>
			)}
		</div>
	);
}
