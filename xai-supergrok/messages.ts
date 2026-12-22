// The plugin's texts people read: the kind's title, the sign-in flow's methods and the errors its code reports.

import { xaiSuperGrokPlugin } from "./plugin.ts";

export const messages = xaiSuperGrokPlugin.messages({
	en: {
		accountTitle: "xAI SuperGrok",
		providerName: "xAI SuperGrok",
		methodOauth: "OAuth device login (new SuperGrok session)",
		methodImport: "Import from ~/.grok/auth.json on this machine",
		statusSignedIn: "Signed in · SuperGrok subscription",
		statusSignInAgain: "Sign in again",
		signInAgain: "Sign in again",
		importMissing: "No SuperGrok session was found in ~/.grok/auth.json on this machine.",
		notSignedIn: "This SuperGrok account is not signed in. Sign in again in its Settings.",
		signInAgainFailed: "Signing in to SuperGrok did not finish. Try again.",
		refreshFailed: "SuperGrok models could not be refreshed.",
		noCandidate: "Choose how to sign in to SuperGrok.",
	},
	de: {
		accountTitle: "xAI SuperGrok",
		providerName: "xAI SuperGrok",
		methodOauth: "OAuth-Geräteanmeldung (neue SuperGrok-Sitzung)",
		methodImport: "Aus ~/.grok/auth.json auf diesem Rechner importieren",
		statusSignedIn: "Angemeldet · SuperGrok-Abo",
		statusSignInAgain: "Erneut anmelden",
		signInAgain: "Erneut anmelden",
		importMissing: "In ~/.grok/auth.json auf diesem Rechner wurde keine SuperGrok-Sitzung gefunden.",
		notSignedIn: "Dieses SuperGrok-Konto ist nicht angemeldet. Melde dich in seinen Einstellungen erneut an.",
		signInAgainFailed: "Die Anmeldung bei SuperGrok wurde nicht abgeschlossen. Versuche es erneut.",
		refreshFailed: "Die SuperGrok-Modelle konnten nicht aktualisiert werden.",
		noCandidate: "Wähle, wie du dich bei SuperGrok anmelden möchtest.",
	},
});
