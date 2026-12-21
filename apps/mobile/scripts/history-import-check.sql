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
