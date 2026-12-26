internal import NitroModules
internal import UIKit

final class ScrollChromeHost: UIView, UIGestureRecognizerDelegate {
  var onDrag: (any Callback<(Double), Void>)?
  private weak var pan: UIPanGestureRecognizer?
  private var lastY: CGFloat = 0

  override init(frame: CGRect) {
    super.init(frame: frame)
    let observer = UITapGestureRecognizer()
    observer.delegate = self
    observer.cancelsTouchesInView = false
    addGestureRecognizer(observer)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  // Observe the scroller's own pan. Refuse the tap so it never competes for the touch.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    pan?.removeTarget(self, action: #selector(dragged(_:)))
    var next = touch.view
    while let view = next, view !== self {
      if view is UITextField || (view as? UITextView)?.isEditable == true { break }
      if let scroll = view as? UIScrollView, !(scroll is UITextView), scroll.isScrollEnabled,
        scroll.bounds.height >= bounds.height * 0.4
      {
        pan = scroll.panGestureRecognizer
        pan?.addTarget(self, action: #selector(dragged(_:)))
        break
      }
      next = view.superview
    }
    return false
  }

  @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
    guard let scroll = gesture.view as? UIScrollView else { return }
    let translation = gesture.translation(in: window)
    if gesture.state == .began {
      lastY = 0
      onDrag?.callAndForget(0)
    }
    defer { lastY = translation.y }
    let delta = lastY - translation.y
    guard gesture.state == .began || gesture.state == .changed,
      abs(translation.y) > abs(translation.x), delta != 0,
      delta < 0 || scroll.contentOffset.y > -scroll.adjustedContentInset.top
    else { return }
    onDrag?.callAndForget(Double(delta))
  }
}
