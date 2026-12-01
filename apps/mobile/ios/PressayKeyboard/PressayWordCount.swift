import PressayWordCountCore

enum PressayWordCount {
  static func count(_ text: String) -> Int {
    let utf16 = Array(text.utf16)
    let result = utf16.withUnsafeBufferPointer {
      pressay_count_words($0.baseAddress, Int32($0.count))
    }
    precondition(result >= 0, "Pressay 字数计量核心失败")
    return Int(result)
  }
}
