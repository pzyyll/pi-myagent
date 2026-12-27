import { method, num, obj, Server } from "@earendil-works/pi-roam/v1";
import { notificationsPlugin } from "./plugin.ts";

export const NotificationAddress = notificationsPlugin.remote("address", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	methods: { port: method(obj({}), num()) },
});
