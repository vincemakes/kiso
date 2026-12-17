import { useState, type ReactNode } from "react";
import type { SettingsReply } from "../../shared/settings.js";
import { t } from "../i18n/index.js";
import { startDemo } from "../state/desk.js";
import { KeyForm } from "./KeyForm.js";

interface Props {
	readonly settings: SettingsReply;
	/** the host's state changed (a key was stored, the tour started): read it again */
	readonly onChanged: () => void;
}

/** The first-run guide, on the home screen while no profile can run: pick a profile, give its key, or watch the scripted tour. */
export function Guide({ settings, onChanged }: Props): ReactNode {
	const [picked, setPicked] = useState<string | null>(null);
	return (
		<div className="guide" data-kind="guide" data-setup={settings.setup}>
			<h2>{t.guideTitle}</h2>
			<p>{settings.setup === "noprofile" ? t.guideNoProfile : t.guideSignIn}</p>
			{settings.setup === "signin" && picked === null
				? settings.profiles.map((p) => (
						<button key={p.name} className="gprofile" onClick={() => setPicked(p.name)} data-profile={p.name}>
							<b>{p.name}</b> <span>{p.model}</span>
							<small>{p.available ? "" : t.guideNotSignedIn}</small>
						</button>
					))
				: null}
			{picked !== null ? (
				<KeyForm profile={picked} onSaved={() => (setPicked(null), onChanged())} onBack={() => setPicked(null)} />
			) : null}
			<button
				className="gdemo"
				onClick={() => void startDemo().then(onChanged)}
				data-act="demo"
			>
				{t.guideDemo}
			</button>
		</div>
	);
}
