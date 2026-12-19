import Foundation
let prefix = String(repeating: "前", count: 25000)
let suffix = String(repeating: "后", count: 25000)
let selected = String(repeating: "选", count: 5000)
precondition(FieldReader.localContent(prefix + selected + suffix, range: CFRange(location: 25000, length: 5000)) == String(repeating: "前", count: 5000) + selected + String(repeating: "后", count: 5000))
precondition(FieldReader.localContent(prefix + selected + "选" + suffix, range: CFRange(location: 25000, length: 5001)) == nil)
precondition(FieldReader.localContent(prefix + suffix, range: CFRange(location: 25000, length: 0)) == String(repeating: "前", count: 5000) + String(repeating: "后", count: 5000))
let emoji = "😀" + String(repeating: "字", count: 9998) + "😀"
precondition(FieldReader.localContent(emoji, range: CFRange(location: 5001, length: 0)) == String(repeating: "字", count: 9998))
