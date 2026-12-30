import AVFoundation
import UIKit

/// Kiso's own camera, reading QR codes only. The camera is asked for here, the first time.
final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
	private let found: (String) -> Void
	private let capture = AVCaptureSession()
	private var preview: AVCaptureVideoPreviewLayer?
	private var done = false

	init(found: @escaping (String) -> Void) {
		self.found = found
		super.init(nibName: nil, bundle: nil)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = .black
		let close = UIButton(configuration: .gray())
		close.configuration?.image = UIImage(systemName: "xmark")
		close.configuration?.cornerStyle = .capsule
		close.accessibilityLabel = "Close"
		close.addAction(UIAction { [weak self] _ in self?.dismiss(animated: true) }, for: .touchUpInside)
		let hint = Look.label("Point at the code on your computer's screen.", size: 17, color: .white)
		hint.textAlignment = .center
		for v in [close, hint] as [UIView] {
			v.translatesAutoresizingMaskIntoConstraints = false
			view.addSubview(v)
		}
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			close.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
			close.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
			close.widthAnchor.constraint(equalToConstant: 44),
			close.heightAnchor.constraint(equalToConstant: 44),
			hint.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 24),
			hint.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -24),
			hint.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -32),
		])
		AVCaptureDevice.requestAccess(for: .video) { granted in
			DispatchQueue.main.async { granted ? self.start() : self.denied(hint) }
		}
	}

	private func denied(_ hint: UILabel) {
		hint.text = "Kiso can't use the camera. Allow it in Settings › Kiso, or copy the code on your computer and paste it here."
	}

	private func start() {
		guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
		      capture.canAddInput(input) else { return }
		capture.addInput(input)
		let output = AVCaptureMetadataOutput()
		guard capture.canAddOutput(output) else { return }
		capture.addOutput(output)
		output.setMetadataObjectsDelegate(self, queue: .main)
		output.metadataObjectTypes = [.qr]
		let layer = AVCaptureVideoPreviewLayer(session: capture)
		layer.videoGravity = .resizeAspectFill
		layer.frame = view.bounds
		view.layer.insertSublayer(layer, at: 0)
		preview = layer
		let session = capture
		DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
	}

	override func viewDidLayoutSubviews() {
		super.viewDidLayoutSubviews()
		preview?.frame = view.bounds
	}

	override func viewWillDisappear(_ animated: Bool) {
		super.viewWillDisappear(animated)
		let session = capture
		DispatchQueue.global(qos: .userInitiated).async { session.stopRunning() }
	}

	func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
		guard !done, let text = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, text.hasPrefix(PairCode.prefix) else { return }
		done = true
		UINotificationFeedbackGenerator().notificationOccurred(.success)
		dismiss(animated: true) { self.found(text) }
	}
}
