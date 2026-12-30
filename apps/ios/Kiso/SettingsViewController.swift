import UIKit
import UserNotifications

/// The app's own settings: the paired computer, what the lock screen shows, Face ID, and signing out.
final class SettingsViewController: UITableViewController {
	private enum Row { case computer, previews, faceID, signOut }
	private let sections: [(String?, [Row], String?)] = [
		("Computer", [.computer], nil),
		("Notices", [.previews], "Commands are sealed so only this phone can read them. Answering from the notice itself comes after "
			+ "it has been tried on a real iPhone; until then a notice opens Kiso."),
		("This phone", [.faceID, .signOut], nil),
	]
	private var previews: UNShowPreviewsSetting = .whenAuthenticated

	init() { super.init(style: .insetGrouped) }

	@available(*, unavailable)
	required init?(coder: NSCoder) { fatalError() }

	override func viewDidLoad() {
		super.viewDidLoad()
		title = "Settings"
		tableView.backgroundColor = Look.ground
		navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in
			self?.dismiss(animated: true)
		})
		Task { @MainActor in
			previews = await UNUserNotificationCenter.current().notificationSettings().showPreviewsSetting
			tableView.reloadData()
		}
	}

	override func numberOfSections(in tableView: UITableView) -> Int { sections.count }
	override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { sections[section].1.count }
	override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? { sections[section].0 }

	override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
		if section == 1, previews == .always {
			return "Your lock screen shows notice text, so commands Kiso asks about are visible there. iOS Settings › Notifications › Show Previews."
		}
		if section == sections.count - 1 {
			let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
			return "Kiso for iPhone \(version) · Signing out here or on the computer takes effect at once."
		}
		return sections[section].2
	}

	override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
		let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
		var content = cell.defaultContentConfiguration()
		let computer = Phone.shared.computer
		switch sections[indexPath.section].1[indexPath.row] {
		case .computer:
			content.text = computer?.name ?? "Not paired"
			content.secondaryText = computer?.origin.host
			content.image = UIImage(systemName: "desktopcomputer")
			cell.selectionStyle = .none
		case .previews:
			content.text = "Lock screen previews"
			content.secondaryText = previews == .always ? "Always" : previews == .never ? "Never" : "When unlocked"
			cell.selectionStyle = .none
		case .faceID:
			content.text = "Face ID to open Kiso"
			let toggle = UISwitch()
			toggle.isOn = Phone.shared.faceIDToOpen
			toggle.addAction(UIAction { _ in Phone.shared.faceIDToOpen = toggle.isOn }, for: .valueChanged)
			cell.accessoryView = toggle
			cell.selectionStyle = .none
		case .signOut:
			content.text = "Sign this phone out of \(computer?.name ?? "the computer")"
			content.textProperties.color = Look.red
		}
		cell.contentConfiguration = content
		return cell
	}

	override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
		tableView.deselectRow(at: indexPath, animated: true)
		guard sections[indexPath.section].1[indexPath.row] == .signOut else { return }
		let name = Phone.shared.computer?.name ?? "the computer"
		let ask = UIAlertController(title: "Sign out of \(name)?", message: "To use Kiso here again, pair this phone again.", preferredStyle: .actionSheet)
		ask.addAction(UIAlertAction(title: "Sign out", style: .destructive) { [weak self] _ in
			Task { @MainActor in
				await Phone.shared.signOut()
				let scene = self?.presentingViewController?.view.window?.windowScene?.delegate as? SceneDelegate
				self?.dismiss(animated: true) { scene?.showRoot() }
			}
		})
		ask.addAction(UIAlertAction(title: "Cancel", style: .cancel))
		present(ask, animated: true)
	}
}
