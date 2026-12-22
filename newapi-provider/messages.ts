// The plugin's texts people read: the kind's title, the sign-in method and the errors its code reports.

import { newapiPlugin } from "./plugin.ts";

export const messages = newapiPlugin.messages({
	en: {
		accountTitle: "NewAPI Gateway",
		providerName: "NewAPI Gateway",
		methodApiKey: "NewAPI Gateway API key",
		promptKey: "NewAPI Gateway API key",
		promptBaseUrl: "NewAPI Gateway base URL",
		statusSignedIn: "Signed in · API key",
		statusSignInAgain: "Sign in again",
		signInAgain: "Sign in again",
		notSignedIn: "This NewAPI gateway is not signed in. Sign in again in its Settings.",
		signInAgainFailed: "Signing in to the NewAPI gateway did not finish. Try again.",
		refreshFailed: "NewAPI models could not be refreshed.",
	},
	de: {
		accountTitle: "NewAPI Gateway",
		providerName: "NewAPI Gateway",
		methodApiKey: "NewAPI-Gateway-API-Schlüssel",
		promptKey: "API-Schlüssel des NewAPI-Gateways",
		promptBaseUrl: "Basis-URL des NewAPI-Gateways",
		statusSignedIn: "Angemeldet · API-Schlüssel",
		statusSignInAgain: "Erneut anmelden",
		signInAgain: "Erneut anmelden",
		notSignedIn: "Dieses NewAPI-Gateway ist nicht angemeldet. Melde dich in seinen Einstellungen erneut an.",
		signInAgainFailed: "Die Anmeldung beim NewAPI-Gateway wurde nicht abgeschlossen. Versuche es erneut.",
		refreshFailed: "Die NewAPI-Modelle konnten nicht aktualisiert werden.",
	},
});
