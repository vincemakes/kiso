import Foundation

/// Where a navigation in the web view may go. The page stays on its computer; a page can never send the person to Safari on its
/// own: only a link the person tapped, in the main frame, opens outside. Everything else foreign is cancelled.
enum Navigation: Equatable {
	case allow
	case outside
	case cancel

	static func decide(_ url: URL?, origin: URL?, mainFrame: Bool, tapped: Bool) -> Navigation {
		guard let url, let scheme = url.scheme?.lowercased() else { return .cancel }
		if let origin, scheme == origin.scheme, url.host == origin.host, url.port == origin.port { return .allow }
		// what the page makes itself: blank frames, and files it builds to hand over (downloads)
		if scheme == "about" || scheme == "blob" { return .allow }
		if mainFrame, tapped, ["https", "http", "mailto"].contains(scheme) { return .outside }
		return .cancel
	}

	/// Whether a download the page starts may go ahead: only the computer's own files, and files the page built itself (blobs).
	/// Anything else goes through `decide`, so a page cannot start a download from another address without a tap.
	static func mayDownload(_ url: URL?, origin: URL?) -> Bool {
		guard let url, let origin, let scheme = url.scheme?.lowercased() else { return false }
		if scheme == "blob" { return true }
		return scheme == origin.scheme && url.host == origin.host && url.port == origin.port
	}
}
