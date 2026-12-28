// One answer on the socket, whole: a write may take only part of it (a picture is some MB), so it is written until all is out.
import Foundation

enum Wire {
	/// `data` through `write` until every byte is out; false when the peer is gone.
	static func all(_ data: Data, _ write: (UnsafeRawPointer, Int) -> Int) -> Bool {
		data.withUnsafeBytes { raw -> Bool in
			guard let base = raw.baseAddress else { return true }
			var done = 0
			while done < raw.count {
				let n = write(base + done, raw.count - done)
				if n > 0 { done += n } else if n < 0 && errno == EINTR { continue } else { return false }
			}
			return true
		}
	}
}
