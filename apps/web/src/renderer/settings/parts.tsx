import type { ReactNode } from "react";

/** A Settings page: its title, then groups of rows. */
export function Page({ id, title, children }: { readonly id: string; readonly title: string; readonly children: ReactNode }): ReactNode {
	return (
		<div className="settings" data-kind="settings" data-page={id}>
			<h1>{title}</h1>
			{children}
		</div>
	);
}

/** A group of rows under its heading; without one (a page that is the group) only the note stands above them. */
export function Group({ title, note, children }: { readonly title?: string | undefined; readonly note?: string; readonly children: ReactNode }): ReactNode {
	return (
		<section>
			<h2>
				{title}
				{note === undefined ? null : <small>{note}</small>}
			</h2>
			<div className="sgroup">{children}</div>
		</section>
	);
}

/** One row of a group: what it is, a line on what it does, and its control at the right. */
export function Row({ label, note, lead, title, children, ...rest }: { readonly label: ReactNode; readonly title?: string; readonly note?: ReactNode; readonly lead?: ReactNode; readonly children?: ReactNode } & Readonly<Record<`data-${string}`, string | boolean>>): ReactNode {
	return (
		<div className="srow" title={title} {...rest}>
			{lead}
			<div className="slabel">
				{label}
				{note === undefined ? null : <small>{note}</small>}
			</div>
			{children === undefined ? null : <div className="sfield">{children}</div>}
		</div>
	);
}

export function Switch({ label, on, disabled = false, onClick, ...rest }: { readonly label: string; readonly on: boolean; readonly disabled?: boolean; readonly onClick: () => void } & Readonly<Record<`data-${string}`, string>>): ReactNode {
	return <button type="button" role="switch" className="switch" aria-label={label} aria-checked={on} disabled={disabled} onClick={onClick} {...rest} />;
}

/** A state in words, with its dot. */
export const Ready = ({ children }: { readonly children: ReactNode }): ReactNode => (
	<span className="m-ready">
		<i className="dot" />
		{children}
	</span>
);
