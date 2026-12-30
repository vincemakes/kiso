/** What `/desk/devices` answers: the browsers signed in to this host. No cookie, and no hash of one. */
export interface Device {
	/** names the sign-in in a revoke; it signs nobody in */
	readonly id: string;
	/** "Safari on macOS", as the browser described itself when it signed in; null for a sign-in an earlier version recorded */
	readonly name: string | null;
	readonly createdAt: number;
	/** to within five minutes, or null when not used since it was recorded */
	readonly lastSeen: number | null;
	/** the browser that asks */
	readonly current: boolean;
	/** the remote address it signed in at; absent: a browser on the host's computer */
	readonly at?: string;
	/** a paired phone (ADR-0074), signed out with its row */
	readonly phone?: true;
}

export interface DevicesReply {
	readonly devices: readonly Device[];
	/** this page may make a link that signs a device in (`{ pair: true }` answers `{ link }`) */
	readonly pairs?: boolean;
	/** this page may pair a phone (`{ phone: true }` answers `{ pair }`, the text its QR code carries) */
	readonly phones?: boolean;
}
