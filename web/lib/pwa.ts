import { useCallback, useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function usePwa() {
	const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
	const [updateWorker, setUpdateWorker] = useState<ServiceWorker | null>(null);
	const [offline, setOffline] = useState(() => (typeof navigator !== "undefined" ? !navigator.onLine : false));

	useEffect(() => {
		const onOnline = () => setOffline(false);
		const onOffline = () => setOffline(true);
		window.addEventListener("online", onOnline);
		window.addEventListener("offline", onOffline);

		const onBeforeInstall = (e: Event) => {
			e.preventDefault();
			setInstallPrompt(e as BeforeInstallPromptEvent);
		};
		const onInstalled = () => setInstallPrompt(null);
		window.addEventListener("beforeinstallprompt", onBeforeInstall);
		window.addEventListener("appinstalled", onInstalled);

		if ("serviceWorker" in navigator) {
			navigator.serviceWorker
				.register("/sw.js")
				.then((reg) => {
					if (reg.waiting) setUpdateWorker(reg.waiting);
					reg.addEventListener("updatefound", () => {
						const next = reg.installing;
						if (!next) return;
						next.addEventListener("statechange", () => {
							if (next.state === "installed" && navigator.serviceWorker.controller) {
								setUpdateWorker(next);
							}
						});
					});
				})
				.catch(() => {
					// ignore SW registration failure in unsupported contexts
				});

			navigator.serviceWorker.addEventListener("controllerchange", () => {
				window.location.reload();
			});
		}

		return () => {
			window.removeEventListener("online", onOnline);
			window.removeEventListener("offline", onOffline);
			window.removeEventListener("beforeinstallprompt", onBeforeInstall);
			window.removeEventListener("appinstalled", onInstalled);
		};
	}, []);

	const installApp = useCallback(async () => {
		if (!installPrompt) return;
		await installPrompt.prompt();
		await installPrompt.userChoice;
		setInstallPrompt(null);
	}, [installPrompt]);

	const applyUpdate = useCallback(() => {
		if (!updateWorker) return;
		updateWorker.postMessage({ type: "SKIP_WAITING" });
	}, [updateWorker]);

	return {
		canInstall: installPrompt !== null,
		installApp,
		offline,
		updateReady: updateWorker !== null,
		applyUpdate,
	};
}
