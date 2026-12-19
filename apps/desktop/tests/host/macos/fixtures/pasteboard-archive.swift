import AppKit

private final class UnavailableData: NSObject, NSPasteboardItemDataProvider {
  func pasteboard(
    _ pasteboard: NSPasteboard?, item: NSPasteboardItem,
    provideDataForType type: NSPasteboard.PasteboardType
  ) {}
}

@main
enum ArchiveProbe {
  static func main() {
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    let format = NSPasteboard.PasteboardType("org.example.binary")
    let bytes = Data([0, 1, 255, 0])
    let first = NSPasteboardItem()
    let second = NSPasteboardItem()
    precondition(first.setString("第一项🌎", forType: .string))
    precondition(first.setData(bytes, forType: format))
    precondition(second.setString("第二项", forType: .string))
    board.prepareForNewContents(with: .currentHostOnly)
    let empty = PasteboardArchive(capturing: board)!
    precondition(board.writeObjects([first, second]))
    let archive = PasteboardArchive(capturing: board)!

    let generation = board.prepareForNewContents(with: .currentHostOnly)
    precondition(board.setString("中转", forType: .string))
    archive.restore(board, ifUnchanged: generation)
    let restored = board.pasteboardItems!
    precondition(restored.count == 2)
    precondition(restored[0].string(forType: .string) == "第一项🌎")
    precondition(restored[0].data(forType: format) == bytes)
    precondition(restored[1].string(forType: .string) == "第二项")

    let stale = board.changeCount
    board.prepareForNewContents(with: .currentHostOnly)
    precondition(board.setString("刚复制", forType: .string))
    empty.restore(board, ifUnchanged: stale)
    precondition(board.string(forType: .string) == "刚复制")
    empty.restore(board, ifUnchanged: board.changeCount)
    precondition(board.pasteboardItems?.isEmpty == true)

    let partial = NSPasteboardItem()
    let provider = UnavailableData()
    precondition(partial.setString("保留", forType: .string))
    precondition(partial.setDataProvider(provider, forTypes: [format]))
    precondition(board.writeObjects([partial]))
    let before = board.changeCount
    precondition(PasteboardArchive(capturing: board) == nil)
    precondition(board.changeCount == before && board.string(forType: .string) == "保留")
  }
}
