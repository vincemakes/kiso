/**
 * kiso-tui — the PURE terminal layer, extracted from the CLI (the
 * escape hatch of ADR-0043, which supersedes ADR-0041). Zero runtime
 * dependencies: input is data,
 * output is bytes. TUI v6 (ADR-0046): the ONE compositor (the single
 * writer — body.ts + dock.ts retired), the component tree, the raw-mode
 * editor, the diff renderer, and the palette.
 */

export { Body, Dock, CURSOR_MARKER, type BodyOptions } from "./compositor.js";
// W21 (the v8 approval round): the approval panel — the bounded block
// that replaces the running tool's live window while a human-chain
// approval is pending (the shape authority is the committed preview).
export {
	panelAffordance,
	panelBlockRows,
	panelLead,
	panelLeadPlain,
	panelLeadWidth,
	panelStatus,
	// TUI2-R2 ④: the pick payload — the panel slot's third occupant.
	PICK_MAX,
	modePickView,
	modelPickView,
	settingsPickView,
	namedPickView,
	pickAffordance,
	pickBlockRows,
	pickLeadPlain,
	type PickOption,
	type PickResult,
	type PickRuntime,
	type PickSpec,
	type PanelArgs,
	type PanelFlavor,
	type PanelPhase,
	deletionRiskHint,
	SAFER_BACK,
	SAFER_DEGRADED,
	SAFER_DEGRADED_TRUNCATED,
	saferDegradedNote,
	type SaferAnswer,
	type SaferFailure,
	type SaferOption,
	type SaferRuntime,
	panelOptions,
	type PanelOption,
	type PanelOptionKind,
	type PanelState,
	type PanelVerdict,
	type PanelView,
} from "./approval-panel.js";
export { Container, foldLine, foldWords, infoSheetRows, visibleWidth, SPINNER, type Component, type FrameCtx, type NoticeMark, type RecallSection } from "./components.js";
export {
	Editor,
	MENU_ITEMS,
	PROMPT,
	PROMPT_WIDTH,
	displayWidth,
	charWidth,
	widthOf,
	type MenuItem,
} from "./editor.js";
export {
	bannerLines,
	COLOR_OFF,
	COLOR_ON,
	currentGround,
	setGround,
	escapeTerminal,
	foldResult,
	foldThinking,
	kUnit,
	palette,
	renderEvent,
	renderRecap,
	sealTiers,
	renderResumeList,
	renderSessionLine,
	renderStatusLine,
	relativeTime,
	renderTerminalGap,
	renderToolSummary,
	TAGLINE,
	MOTTO,
	WORDMARK_W,
	type BannerFact,
	type BannerMeta,
	toolTarget,
	truncateRow,
	type Palette,
	type PathResolver,
	type RecapStats,
	type ResumeMeta,
	type RenderInput,
	type RenderResult,
	type RunUsage,
} from "./lines.js";
export { editFileDiff, editFileHunksDiff, hunksDiff, hunksOf, truncateDiff, writeFileDiff, type DiffLine, type DiffResult, type Hunk } from "./diff.js";
// KC2 §5: the status rows' formatters — the CLI keeps the state and the
// repaint, the terminal layer owns what the row says.
export { STATUS_GLYPHS, cacheHitPct, compactingStatus, composeRow, ctxMeter, decodeRate, liveRow, retrySegment, statusBar, tasksSegment, waitWords, workingRow, type BarInput, type CompactingProgress, type RetryOnRow, type WaitOnRow, type RowSegment, type TaskCountsOnRow } from "./status.js";
// TUI2-R1 (E): /context's attribution rows — a pure function of the
// counts the trace sidecar already records (the CLI reads, this renders).
export { contextRows, contextSheetRows, contextUnavailableRows, contextUnavailableSheetRows, meterCells, type ContextLedger } from "./context-ledger.js";
// KC3 §1 (the extraction): the human-facing strings — the prompt, the
// project-trust listing/view/note, the uncertain execution's view. The
// FLOW (who is asked, what a verdict means) stays in the cli.
export { interactivePrompt, projectTrustRows, projectTrustView, projectUntrustedNote, uncertainView, type TrustArtifact } from "./strings.js";
// KC3 §3/§5: the @ file picker's pure half — the subsequence filter, the
// deterministic rank, and the ONE cap the CLI's file source shares.
export { AT_CAP, AT_SKIP, AT_VISIBLE, atEmbed, atFilter, atPanelRows, bandHeader, longestRun, type AtItem, type AtMatch } from "./at-picker.js";
// TUI2-R2 ①–③: the session picker's pure half — the durability badge,
// the row (picked or printed), the band, and the filter. The CARDS are
// the cli's projection (session-cards.ts); this turns them into bytes.
export {
	idColumn,
	sessionAge,
	sessionFilter,
	sessionListFooter,
	sessionListHeader,
	sessionListUnknownLine,
	sessionListOneOffLine,
	sessionListRow,
	sessionNote,
	sessionPickerRows,
	// 0.40.0: the workspace scope — pure, so `kiso sessions` and the picker
	// scope by one rule
	scopeSessions,
	scopeTitle,
	type PickScopeState,
	type SessionCardView,
	type SessionPickState,
} from "./session-picker.js";
// KC3.5 (the ask round): the ask view — the panel machinery generalized.
// The cli composes the view and hands the answers to the tool; the keys,
// the rows and the walk are the terminal layer's.
export {
	ASK_HEADER_CAP,
	ASK_MAX_OPTIONS,
	ASK_MAX_QUESTIONS,
	ASK_MIN_OPTIONS,
	askAffordance,
	askAnswers,
	askBlockRows,
	askCommitCustom,
	askDeclineAll,
	askDeclineList,
	askKey,
	askLeadPlain,
	askStart,
	askStatus,
	askView,
	type AskAnswer,
	type AskOption,
	type AskQuestion,
	type AskResult,
	type AskRuntime,
	type AskSpec,
	type AskStep,
} from "./ask-panel.js";
// KC3.5 §4: the interrupted-ask copy — the SAME uncertainty gate, said
// honestly for a question nobody answered (the ① probe's surface).
// TUI2-R1 (D): the keys sheet + THE key table — one source for the ?
// overlay and /help's keys row.
export { currentGroundRgb, parseOscColor, resolveGround, type Ground, type Rgb } from "@vincemakes/kiso-tui-cells";
// one duration form: the CLI's own surfaces label a settled duration the
// way a settled card does, rather than writing a second one.
export { settledLabel } from "@vincemakes/kiso-tui-cells";
export { KEY_BINDINGS, SHEET_CLOSE, coldResumeLine, coldResumeView, displayVerb, extensionsBannerText, extensionsFact, helpRows, keysHelpRow, keysSheetRows, slashCommandNames, unansweredAskView, type BannerExtension, type KeyBinding } from "./strings.js";
