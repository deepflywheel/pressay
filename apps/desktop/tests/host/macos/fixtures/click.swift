// Deliver a real left-click event at screen coordinates (x, y) once (CGEvent, HID layer).
// For exclusive use by the host: It requires accessibility authorization and shares the same premises as the helper contract test case.
import CoreGraphics
import Foundation
import AppKit

let arguments = CommandLine.arguments
if arguments.dropFirst().first == "--activate-finder" {
  guard let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first,
        finder.activate(options: [.activateIgnoringOtherApps]) else {
    exit(1)
  }
  let deadline = Date().addingTimeInterval(5)
  while Date() < deadline {
    if NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.finder" { exit(0) }
    RunLoop.current.run(until: Date().addingTimeInterval(0.05))
  }
  exit(1)
}
if arguments.dropFirst().first == "--frontmost" {
  print(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "unknown")
  exit(0)
}
guard arguments.count >= 3, let x = Double(arguments[1]), let y = Double(arguments[2]) else {
  FileHandle.standardError.write("usage: click.swift <x> <y>\n".data(using: .utf8)!)
  exit(2)
}
let point = CGPoint(x: x, y: y)
func post(_ type: CGEventType) {
  guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left) else {
    exit(1)
  }
  // Normal clicks cannot inherit the modifier keys of the host; clicking Command will hit the background window but not activate the application.
  event.flags = []
  event.post(tap: .cghidEventTap)
}
post(.mouseMoved)
usleep(80_000)
post(.leftMouseDown)
usleep(60_000)
post(.leftMouseUp)
usleep(50_000)
