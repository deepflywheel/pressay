import AppKit

/// Pasteboard items become invalid when ownership changes. Build fresh items
/// before taking ownership so a failed or partial snapshot never replaces data.
struct PasteboardArchive {
  private let items: [NSPasteboardItem]

  init?(capturing pasteboard: NSPasteboard) {
    guard let originals = pasteboard.pasteboardItems else { return nil }
    var copies: [NSPasteboardItem] = []
    for original in originals {
      let copy = NSPasteboardItem()
      let types = original.types
      guard !types.isEmpty else { return nil }
      for type in types {
        guard let data = original.data(forType: type), copy.setData(data, forType: type) else { return nil }
      }
      copies.append(copy)
    }
    items = copies
  }

  init?(text: String) {
    let item = NSPasteboardItem()
    guard item.setString(text, forType: .string) else { return nil }
    items = [item]
  }

  func restore(_ pasteboard: NSPasteboard, ifUnchanged generation: Int) {
    guard pasteboard.changeCount == generation else { return }
    let prepared = pasteboard.prepareForNewContents(with: [.currentHostOnly])
    guard !items.isEmpty, pasteboard.changeCount == prepared else { return }
    pasteboard.writeObjects(items)
  }
}
