import AVFoundation
import UIKit

/// Kiso's own camera, reading QR codes only. The camera is asked for here, the first time.
final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
	private let found: (String) -> Void
	private let capture = AVCaptureSession()
	private var preview: AVCaptureVideoPreviewLayer?
	private var done = false
	private let hint = Look.label("Hold the phone so the code fits in the frame.\nNothing is sent until it is read.", size: 15,
	                              color: UIColor(white: 1, alpha: 0.86))

	init(found: @escaping (String) -> Void) {
		self.found = found
		super.init(nibName: nil, bundle: nil)
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = Look.rgb(0x1D1F24)
		overrideUserInterfaceStyle = .dark

		let close = GlassView.key("xmark", label: "Close") { [weak self] in self?.dismiss(animated: true) }
		let label = GlassView(Look.label("Scan the code on your computer", size: 16, weight: .semibold, color: .white), round: false)
		let finder = Finder()
		hint.textAlignment = .center
		for v in [close, label, finder, hint] as [UIView] {
			v.translatesAutoresizingMaskIntoConstraints = false
			view.addSubview(v)
		}
		let guide = view.safeAreaLayoutGuide
		NSLayoutConstraint.activate([
			close.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
			close.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 14),
			label.centerYAnchor.constraint(equalTo: close.centerYAnchor),
			label.leadingAnchor.constraint(equalTo: close.trailingAnchor, constant: 14),
			label.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -14),
			finder.centerXAnchor.constraint(equalTo: view.centerXAnchor),
			finder.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -40),
			finder.widthAnchor.constraint(equalToConstant: 250),
			finder.heightAnchor.constraint(equalToConstant: 250),
			hint.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
			hint.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
			hint.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -36),
		])
		AVCaptureDevice.requestAccess(for: .video) { granted in
			DispatchQueue.main.async { granted ? self.start() : self.denied() }
		}
	}

	private func denied() {
		hint.text = "Kiso can't use the camera. Allow it in Settings › Kiso, or copy the code on your computer and paste it in Kiso."
	}

	private func start() {
		// no camera at all (the Simulator): the frame stays, with nothing in it
		guard let camera = AVCaptureDevice.default(for: .video) else { return }
		guard let input = try? AVCaptureDeviceInput(device: camera),
		      capture.canAddInput(input) else { return denied() }
		capture.addInput(input)
		let output = AVCaptureMetadataOutput()
		guard capture.canAddOutput(output) else { return denied() }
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

/// Four white corners round the place the code should be.
private final class Finder: UIView {
	override init(frame: CGRect) {
		super.init(frame: frame)
		isUserInteractionEnabled = false
		backgroundColor = .clear
	}

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func draw(_ rect: CGRect) {
		let path = UIBezierPath(), s: CGFloat = 46, r: CGFloat = 22, w = bounds.width, h = bounds.height, i: CGFloat = 2.5
		path.move(to: CGPoint(x: i, y: s)); path.addLine(to: CGPoint(x: i, y: r))
		path.addQuadCurve(to: CGPoint(x: r, y: i), controlPoint: CGPoint(x: i, y: i)); path.addLine(to: CGPoint(x: s, y: i))
		path.move(to: CGPoint(x: w - s, y: i)); path.addLine(to: CGPoint(x: w - r, y: i))
		path.addQuadCurve(to: CGPoint(x: w - i, y: r), controlPoint: CGPoint(x: w - i, y: i)); path.addLine(to: CGPoint(x: w - i, y: s))
		path.move(to: CGPoint(x: i, y: h - s)); path.addLine(to: CGPoint(x: i, y: h - r))
		path.addQuadCurve(to: CGPoint(x: r, y: h - i), controlPoint: CGPoint(x: i, y: h - i)); path.addLine(to: CGPoint(x: s, y: h - i))
		path.move(to: CGPoint(x: w - s, y: h - i)); path.addLine(to: CGPoint(x: w - r, y: h - i))
		path.addQuadCurve(to: CGPoint(x: w - i, y: h - r), controlPoint: CGPoint(x: w - i, y: h - i)); path.addLine(to: CGPoint(x: w - i, y: h - s))
		UIColor.white.setStroke()
		path.lineWidth = 5
		path.lineCapStyle = .round
		path.stroke()
	}
}
