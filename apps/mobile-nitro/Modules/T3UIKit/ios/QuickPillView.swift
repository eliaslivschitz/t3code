internal import NitroModules
internal import UIKit

/// The recording a held button started, above the tab bar of whatever screen is open.
@MainActor
final class QuickPillView: UIVisualEffectView {
  private static weak var current: QuickPillView?
  private static let target: CGFloat = 44

  private let titleLabel = UILabel()
  private let levelDot = UIView()
  private let timeLabel = UILabel()
  private let statusLabel = UILabel()
  private let stack = UIStackView()
  private let textStack = UIStackView()
  private var buttons: [UIView] = []

  static func show(
    in host: UIView, title: String, status: String, kind: String, actions: [QuickPillAction],
    onAction: any Callback<(String), Void>
  ) {
    let pill: QuickPillView
    if let existing = current, existing.superview === host {
      pill = existing
    } else {
      current?.removeFromSuperview()
      pill = QuickPillView()
      host.addSubview(pill)
      let guide = host.safeAreaLayoutGuide
      let fill = pill.widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -24)
      fill.priority = .defaultHigh
      NSLayoutConstraint.activate([
        fill,
        pill.widthAnchor.constraint(lessThanOrEqualToConstant: 440),
        pill.centerXAnchor.constraint(equalTo: guide.centerXAnchor),
        pill.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -76),
      ])
      current = pill
      pill.alpha = 0
      UIView.animate(withDuration: 0.18) { pill.alpha = 1 }
    }
    pill.apply(title: title, status: status, kind: kind, actions: actions, onAction: onAction)
  }

  static func update(time: String, level: Double) {
    guard let pill = current else { return }
    pill.timeLabel.text = time
    let scale = 0.4 + 0.6 * min(max(level, 0), 1)
    pill.levelDot.transform = CGAffineTransform(scaleX: scale, y: scale)
  }

  static func hide() {
    guard let pill = current else { return }
    current = nil
    pill.isUserInteractionEnabled = false
    UIView.animate(
      withDuration: 0.16,
      animations: { pill.alpha = 0 },
      completion: { _ in pill.removeFromSuperview() })
  }

  private init() {
    super.init(effect: nil)
    if #available(iOS 26.0, *) {
      effect = UIGlassEffect()
    } else {
      effect = UIBlurEffect(style: .systemThickMaterial)
    }
    translatesAutoresizingMaskIntoConstraints = false
    layer.cornerRadius = 26
    layer.cornerCurve = .continuous
    clipsToBounds = true

    titleLabel.font = .preferredFont(forTextStyle: .caption1)
    titleLabel.textColor = .secondaryLabel
    statusLabel.font = .preferredFont(forTextStyle: .subheadline)
    timeLabel.font = .monospacedDigitSystemFont(ofSize: 15, weight: .regular)
    timeLabel.textColor = .label
    timeLabel.isAccessibilityElement = false
    timeLabel.setContentHuggingPriority(.required, for: .horizontal)
    timeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
    levelDot.backgroundColor = .systemRed
    levelDot.layer.cornerRadius = 7
    levelDot.translatesAutoresizingMaskIntoConstraints = false

    let row = UIStackView(arrangedSubviews: [levelDot, timeLabel, statusLabel])
    row.alignment = .center
    row.spacing = 8
    textStack.axis = .vertical
    textStack.spacing = 1
    textStack.addArrangedSubview(titleLabel)
    textStack.addArrangedSubview(row)
    stack.alignment = .center
    stack.spacing = 4
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.addArrangedSubview(textStack)
    contentView.addSubview(stack)
    NSLayoutConstraint.activate([
      levelDot.widthAnchor.constraint(equalToConstant: 14),
      levelDot.heightAnchor.constraint(equalToConstant: 14),
      stack.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.target),
      stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 4),
      stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -4),
      stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4),
      stack.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4),
    ])
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private func apply(
    title: String, status: String, kind: String, actions: [QuickPillAction],
    onAction: any Callback<(String), Void>
  ) {
    let recording = kind == "recording"
    titleLabel.text = title
    titleLabel.isHidden = title.isEmpty
    levelDot.isHidden = !recording
    timeLabel.isHidden = !recording
    if statusLabel.text != status {
      statusLabel.text = status
      UIAccessibility.post(notification: .announcement, argument: status)
    }
    statusLabel.numberOfLines = kind == "error" ? 3 : 2
    statusLabel.textColor = kind == "error" ? .systemRed : recording ? .secondaryLabel : .label

    for button in buttons { button.removeFromSuperview() }
    buttons = actions.map { makeButton($0, onAction: onAction) }
    for (index, button) in buttons.enumerated() {
      // The first action dismisses the recording; the others follow its text.
      if index == 0, !actions[index].primary {
        stack.insertArrangedSubview(button, at: 0)
      } else {
        stack.addArrangedSubview(button)
      }
    }
    if kind == "busy" {
      let spinner = UIActivityIndicatorView(style: .medium)
      spinner.startAnimating()
      spinner.widthAnchor.constraint(equalToConstant: Self.target).isActive = true
      stack.addArrangedSubview(spinner)
      buttons.append(spinner)
    }
  }

  private func makeButton(
    _ action: QuickPillAction, onAction: any Callback<(String), Void>
  ) -> UIButton {
    var configuration: UIButton.Configuration = action.primary ? .filled() : .plain()
    configuration.cornerStyle = .capsule
    if action.text.isEmpty {
      configuration.image = UIImage(
        systemName: action.systemImage,
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold))
      configuration.contentInsets = .zero
    } else {
      configuration.title = action.text
    }
    if action.primary {
      configuration.baseBackgroundColor = ComposeTab.primaryTintColor
    } else {
      configuration.baseForegroundColor = action.text.isEmpty ? .label : ComposeTab.primaryTintColor
    }
    let id = action.id
    let button = UIButton(
      configuration: configuration, primaryAction: UIAction { _ in onAction.callAndForget(id) })
    button.accessibilityLabel = action.title
    button.setContentCompressionResistancePriority(.required, for: .horizontal)
    button.heightAnchor.constraint(equalToConstant: Self.target).isActive = true
    button.widthAnchor.constraint(greaterThanOrEqualToConstant: Self.target).isActive = true
    return button
  }
}
