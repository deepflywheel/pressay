import AppKit
import Darwin
import Foundation

// Never take focus or clipboard ownership outside the disposable host guest.
var virtualized: Int32 = 0
var size = MemoryLayout.size(ofValue: virtualized)
guard sysctlbyname("kern.hv_vmm_present", &virtualized, &size, nil, 0) == 0,
      virtualized == 1,
      FileManager.default.currentDirectoryPath == "/Users/admin/work/pressay-host/apps/desktop"
else { fatalError("Expected the isolated macOS host guest") }

final class PromisedClipboard: NSObject, NSPasteboardItemDataProvider {
  private(set) var requests = 0

  func pasteboard(
    _ pasteboard: NSPasteboard?, item: NSPasteboardItem,
    provideDataForType type: NSPasteboard.PasteboardType
  ) {
    requests += 1
    item.setString("旧剪贴板", forType: type)
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(
  contentRect: NSRect(x: 100, y: 100, width: 500, height: 240),
  styleMask: [.titled, .closable], backing: .buffered, defer: false)
let mode = CommandLine.arguments.dropFirst().first ?? ""
let compatibility = ["--paste", "--copy-before", "--copy-after", "--unread", "--cancel"].contains(mode)
let transient = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
let editor = NSTextView(frame: window.contentView!.bounds)
editor.isRichText = false
editor.isEditable = true

final class PasteAction: NSObject {
  var generation: Int?

  @objc func receive(_ sender: Any?) {
    let board = NSPasteboard.general
    generation = board.changeCount
    precondition(board.types?.contains(transient) == true)
    if mode == "--cancel" {
      FileHandle.standardError.write(Data("cancel-pending-paste\n".utf8))
      return
    }
    if mode == "--unread" { return }
    if mode == "--copy-after" { editor.paste(sender) }
    // Simulate a user copying during the paste, before or after the text was consumed.
    board.prepareForNewContents(with: .currentHostOnly)
    precondition(board.setString("新复制", forType: .string))
  }
}
let handler = PasteAction()
if compatibility {
  // This view has no scroll parent. It must receive the ordinary paste command.
  window.contentView = editor
  let menu = NSMenu()
  let edit = NSMenu(title: "Edit")
  menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
  if mode == "--paste" {
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
  } else {
    edit.addItem(withTitle: "Paste", action: #selector(PasteAction.receive(_:)), keyEquivalent: "v").target = handler
  }
  app.mainMenu = menu
} else {
  let scroll = NSScrollView(frame: window.contentView!.bounds)
  scroll.documentView = editor
  window.contentView = scroll
}

// Advertise the text before the remote marker so an eager, per-type archive is observable.
let board = NSPasteboard.general
let provider = PromisedClipboard()
let item = NSPasteboardItem()
let marker = NSPasteboard.PasteboardType("com.apple.is-remote-clipboard")
precondition(item.setDataProvider(provider, forTypes: [.string]))
precondition(item.setData(Data(), forType: marker))
board.prepareForNewContents(with: .currentHostOnly)
precondition(board.writeObjects([item]))
precondition(board.types?.contains(marker) == true && board.types?.contains(.string) == true)
let baseline = board.changeCount
precondition(provider.requests == 0)

let prefix = "前🍀"
let selection = mode == "--replace" ? "旧🦉文" : ""
editor.string = prefix + selection + "后"
DispatchQueue.main.async {
  window.makeKeyAndOrderFront(nil)
  app.activate(ignoringOtherApps: true)
  precondition(window.makeFirstResponder(editor))
  editor.setSelectedRange(NSRange(location: prefix.utf16.count, length: selection.utf16.count))
}

// The parent closes stdin after the helper replies. Keep AppKit responsive to AX and data requests.
DispatchQueue.global().async {
  _ = readLine()
  DispatchQueue.main.asyncAfter(deadline: .now() + (compatibility ? 0.8 : 0)) {
    let unchanged = board.changeCount == baseline
    var report: [String: Any] = [
      "text": editor.string, "requests": provider.requests, "clipboardUnchanged": unchanged,
    ]
    if mode == "--paste" {
      report["restored"] = board.types?.contains(marker) == true && board.string(forType: .string) == "旧剪贴板"
    } else if mode == "--cancel" {
      report["sameGeneration"] = handler.generation == board.changeCount
      report["transient"] = board.types?.contains(transient)
    } else if compatibility {
      if mode == "--unread" {
        // The first read must be an actual paste, without a diagnostic read or a second copy.
        report["newGeneration"] = handler.generation.map { board.changeCount > $0 }
        report["transient"] = board.types?.contains(transient)
        editor.paste(nil)
        report["manualPaste"] = editor.string
      }
      report["clipboard"] = board.string(forType: .string)
    }
    if unchanged { board.clearContents() }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: report))
    exit(0)
  }
}
app.run()
