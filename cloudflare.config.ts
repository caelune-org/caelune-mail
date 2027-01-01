import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const worker = defineWorker({
	name: "caelune-mail",
	compatibilityDate: "2026-11-17",
	entrypoint,
	domains: ["mail.caelune.org"],
	exports: {
		AuthDirectoryDO: exports.durableObject({ storage: "sqlite" }),
		MailAccountDO: exports.durableObject({ storage: "sqlite" }),
	},
	env: {
		AUTH_DO: bindings.durableObject({ worker: "caelune-mail", exportName: "AuthDirectoryDO" }),
		MAIL_DO: bindings.durableObject({ worker: "caelune-mail", exportName: "MailAccountDO" }),
		ASSETS: bindings.assets(),
		JWT_SECRET: bindings.secret(),
		ENCRYPTION_KEY: bindings.secret(),
	},
});

export default defineConfig({ worker });
