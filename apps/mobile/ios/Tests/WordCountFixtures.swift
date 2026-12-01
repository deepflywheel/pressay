import Foundation

enum WordCountFixtures {
  private struct Fixture: Decodable {
    let countWords: [Entry]
  }

  private struct Entry: Decodable {
    let name: String
    let text: String
    let expected: Int
  }

  static func mismatches(in file: URL) throws -> [String] {
    let entries = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file)).countWords
    precondition(!entries.isEmpty, "字数计量夹具为空")
    return entries.compactMap { entry in
      let actual = PressayWordCount.count(entry.text)
      return actual == entry.expected ? nil : "\(entry.name): 期望 \(entry.expected)，实际 \(actual)"
    }
  }
}
