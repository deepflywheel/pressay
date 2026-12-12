import SwiftUI

/// Empty host application; the UI test bundle that drives the device runs against it.
@main struct DriverHostApp: App {
  var body: some Scene { WindowGroup { Text("Pressay acceptance driver host") } }
}
