internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridScrollChromeView: HybridScrollChromeViewSpec {
  typealias AllowedChildrenType = any View

  let view = ScrollChromeHost()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  func setOnDrag(listener: (any Callback<(Double), Void>)?) throws {
    view.onDrag = listener
  }
}
