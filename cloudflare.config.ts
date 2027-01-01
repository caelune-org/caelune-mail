import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const worker = defineWorker({
	name: "caelune-mail",
	compatibilityDate: "2026-11-17",
	entrypoint,
	domains: ["mail.caelune.org"],
	exports: {
		MailAccountDO: exports.durableObject({ storage: "sqlite" }),
		AuthDirectoryDO: exports.durableObject({ state: "deleted" }),
	},
	env: {
		MAIL_DO: bindings.durableObject({ worker: "caelune-mail", exportName: "MailAccountDO" }),
		ASSETS: bindings.assets(),
		ENCRYPTION_KEY: bindings.secret(),
	},
});

export default defineConfig({ worker });
