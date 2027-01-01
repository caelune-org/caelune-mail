export type MailProvider = "icloud" | "custom" | "caelune";

export interface MailAccountPublic {
	id: string;
	provider: MailProvider;
	email: string;
	displayName: string;
	imapHost: string;
	imapPort: number;
	smtpHost: string;
	smtpPort: number;
	authUser: string;
	sentFolder: string;
	trashFolder: string;
	createdAt: number;
}

export interface MailAccountSecret extends MailAccountPublic {
	appPassword: string;
}

export interface ImapFolder {
	name: string;
	flags: string[];
	role: "inbox" | "sent" | "trash" | "drafts" | "junk" | "other";
}

export interface MailHeaderItem {
	uid: number;
	flags: string[];
	seen: boolean;
	flagged: boolean;
	size: number;
	date: string;
	subject: string;
	from: string;
	to: string;
	messageId: string;
}

export interface SendMailPayload {
	accountId: string;
	to: string[];
	cc?: string[];
	subject: string;
	text: string;
	html?: string;
	inReplyTo?: string;
}

export interface JwtClaims {
	sub: string;
	username: string;
	exp: number;
}

export type WsClientMessage =
	| { type: "ping" }
	| { type: "watch"; accountId: string; folder?: string };

export type WsServerMessage =
	| { type: "pong" }
	| { type: "new_mail"; accountId: string; folder: string; exists: number }
	| { type: "auth_error"; accountId: string; message: string };
