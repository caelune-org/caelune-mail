declare module "https://account.caelune.org/sdk.js" {
	export const ISSUER: "https://account.caelune.org";
	export type CaeluneUser = { id: string; username: string };
	export class Caelune {
		constructor(opts: string | { clientId: string; redirectUri?: string; storage?: "local" | "session" });
		readonly clientId: string;
		readonly redirectUri: string;
		readonly token: string | null;
		readonly user: CaeluneUser | null;
		current(): Promise<CaeluneUser | null>;
		signIn(): Promise<CaeluneUser>;
		signOut(): Promise<void>;
	}
	export function verify(
		input: string | Request | { headers: Headers | { authorization?: string } },
		opts?: { clientId?: string },
	): Promise<CaeluneUser | null>;
}
