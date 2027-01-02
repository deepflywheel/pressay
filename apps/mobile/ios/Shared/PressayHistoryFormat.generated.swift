// Generated from @pressay/local-storage by scripts/generate-native-sources.mjs.
import Foundation

enum PressayHistoryFormat {
  static let statuses: Set<String> = ["inserted", "copied", "closed", "failed"]
  static func fallbackStatus(copied: Bool) -> String { copied ? "copied" : "failed" }
  static let date = try? NSRegularExpression(pattern: "^(?:(?:[0-9][0-9][2468][048]|[0-9][0-9][13579][26]|[0-9][0-9]0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|(?:02)-(?:0[1-9]|1[0-9]|2[0-8])))T(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?(?:Z))$")
  static let verifyImport = """
    WITH incoming(id, original) AS (VALUES (?1, ?2))
    SELECT EXISTS(SELECT 1 FROM history_deletions WHERE id = ?1) AS deleted,
           saved.entry, saved.pending_source, saved.pending_digest,
           CASE
             WHEN julianday(saved.createdAt) > julianday(json_extract(original, '$.createdAt')) THEN 'newer'
             WHEN julianday(saved.createdAt) < julianday(json_extract(original, '$.createdAt')) THEN 'older'
             WHEN saved.createdAt = json_extract(original, '$.createdAt') AND NOT EXISTS (
               SELECT fullkey, type, atom
               FROM json_tree(CASE WHEN json_extract(original, '$.context._encrypted') = 1
                                   THEN original ELSE json_remove(original, '$.context') END)
               EXCEPT SELECT fullkey, type, atom FROM json_tree(saved.entry)
             ) THEN 'match'
             ELSE 'different'
           END AS proof
    FROM incoming LEFT JOIN (SELECT * FROM history_entries WHERE id = ?1) saved ON saved.id = incoming.id
    """
}
