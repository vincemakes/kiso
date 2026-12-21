import type { ReactNode } from "react";

/**
 * Code in a file's Code view and in Changes, coloured by a few kinds only: comments, strings, numbers and keywords. A light hand, not a parser: no
 * language is understood, a file that is not code is shown as it is, and the text is never changed (only wrapped).
 */
const HASH = /\.(py|sh|bash|zsh|rb|ya?ml|toml|r|pl)$/i;
const SLASH = /\.(m?[jt]sx?|cjs|cts|json|css|scss|less|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|dart|scala)$/i;
const WORDS =
	"as|async|await|break|case|catch|class|const|continue|def|default|del|do|elif|else|enum|except|export|extends|false|fi|finally|fn|for|from|func|function|if|impl|import|in|interface|let|match|mod|new|nil|None|null|package|pass|pub|return|self|static|struct|switch|then|this|throw|true|True|False|try|type|typeof|undefined|use|var|void|while|with|yield";

const pattern = (hash: boolean): RegExp =>
	new RegExp(`(${hash ? "#[^\\n]*" : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/"})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b\\d[\\w.]*)|\\b(${WORDS})\\b`, "g");
const KINDS = ["com", "str", "num", "kw"] as const;

/** The text of `path` with its tokens marked (`data-tok`), or the text itself when the file is not code this knows. */
export function coloured(path: string, text: string): ReactNode {
	const hash = HASH.test(path);
	if (!hash && !SLASH.test(path)) return text;
	const out: ReactNode[] = [];
	let at = 0;
	for (const m of text.matchAll(pattern(hash))) {
		const kind = KINDS[m.slice(1).findIndex((g) => g !== undefined)];
		if (kind === undefined) continue;
		if (m.index > at) out.push(text.slice(at, m.index));
		out.push(<span key={m.index} data-tok={kind}>{m[0]}</span>);
		at = m.index + m[0].length;
	}
	out.push(text.slice(at));
	return out;
}

/** One line on its own, as Changes shows it: a line inside a block comment is known by the star it starts with. */
export const colouredLine = (path: string, line: string): ReactNode => (SLASH.test(path) && /^\s*(\/\*|\*( |\/|$))/.test(line) ? <span data-tok="com">{line}</span> : coloured(path, line));
