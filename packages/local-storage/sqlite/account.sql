-- migration 0001_initial_schema
CREATE TABLE history (
  id TEXT NOT NULL,
  status TEXT, text TEXT, transcript TEXT, mode TEXT, delivery TEXT, command TEXT,
  appName TEXT, detectedLanguage TEXT, durationMs INTEGER, wordCount INTEGER,
  createdAt TEXT, asrComplete INTEGER, audio_context TEXT, audio_local_path TEXT, audio_metadata TEXT
);
-- statement
CREATE UNIQUE INDEX history_entry_id ON history(id) WHERE status IS NOT NULL;
-- statement
CREATE UNIQUE INDEX history_audio_only ON history(audio_local_path) WHERE status IS NULL;
-- statement
CREATE INDEX history_audio_path ON history(audio_local_path);
-- statement
CREATE INDEX history_date ON history(createdAt DESC) WHERE status IS NOT NULL;
-- statement
CREATE TABLE history_details (
  id TEXT PRIMARY KEY, extra TEXT NOT NULL, context_present INTEGER NOT NULL, pending_source TEXT, pending_digest TEXT
);
-- statement
CREATE INDEX history_pending ON history_details(pending_source,pending_digest) WHERE pending_source IS NOT NULL;
-- statement
CREATE TABLE legacy_cleanup(path TEXT PRIMARY KEY, manifest_digest TEXT);
-- statement
CREATE TABLE legacy_lines(source TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(source,digest)) WITHOUT ROWID;
-- statement
CREATE TRIGGER forget_imported_lines AFTER DELETE ON legacy_cleanup BEGIN
  DELETE FROM legacy_lines WHERE source=OLD.path;
END;
-- statement
CREATE TABLE history_deletions (id TEXT PRIMARY KEY);
-- statement
CREATE VIEW write_history(entry, audio_path, policy, source, digest) AS SELECT NULL,NULL,NULL,NULL,NULL WHERE 0;
-- statement
CREATE TRIGGER write_history_row INSTEAD OF INSERT ON write_history
WHEN NOT EXISTS (SELECT 1 FROM history_deletions WHERE id = json_extract(NEW.entry, '$.id'))
 AND NOT EXISTS (SELECT 1 FROM history WHERE id = json_extract(NEW.entry, '$.id') AND status IS NOT NULL AND
   (NEW.policy = 'append' OR (NEW.policy = 'import' AND julianday(createdAt) >= julianday(json_extract(NEW.entry, '$.createdAt')))))
BEGIN
  -- 新版历史行可能改为关联另一条录音，原录音仍按自己的保留期管理。
  INSERT OR IGNORE INTO history(id,audio_local_path,audio_metadata)
    SELECT substr(audio_local_path,12,36),audio_local_path,audio_metadata FROM history h
    WHERE h.id=json_extract(NEW.entry,'$.id') AND h.status IS NOT NULL AND h.audio_local_path IS NOT NULL
      AND h.audio_local_path IS NOT NEW.audio_path AND NOT EXISTS
      (SELECT 1 FROM history sibling WHERE sibling.id <> h.id AND sibling.audio_local_path=h.audio_local_path);
  INSERT INTO history(
    id, status, text, transcript, mode, delivery, command, appName, detectedLanguage,
    durationMs, wordCount, createdAt, asrComplete, audio_context, audio_local_path, audio_metadata
  ) VALUES (
    json_extract(NEW.entry,'$.id'),
    json_extract(NEW.entry,'$.status'),
    json_extract(NEW.entry,'$.text'),
    CASE WHEN json_type(NEW.entry,'$.transcript') = 'text' THEN json_extract(NEW.entry,'$.transcript') END,
    coalesce(nullif(json_extract(NEW.entry,'$.inputMode'),''), json_extract(NEW.entry,'$.mode')),
    json_extract(NEW.entry,'$.delivery'),
    NEW.entry -> '$.command',
    json_extract(NEW.entry,'$.appName'),
    json_extract(NEW.entry,'$.detectedLanguage'),
    json_extract(NEW.entry,'$.durationMs'),
    json_extract(NEW.entry,'$.wordCount'),
    json_extract(NEW.entry,'$.createdAt'),
    json_extract(NEW.entry,'$.asrComplete'),
    CASE WHEN json_type(NEW.entry,'$.context')='object' THEN NEW.entry -> '$.context' END,
    NEW.audio_path,
    (SELECT audio_metadata FROM history WHERE audio_local_path=NEW.audio_path AND audio_metadata IS NOT NULL LIMIT 1)
  )
  ON CONFLICT(id) WHERE status IS NOT NULL DO UPDATE SET
    status=excluded.status, text=excluded.text, transcript=excluded.transcript,
    mode=excluded.mode, delivery=excluded.delivery, command=excluded.command,
    appName=excluded.appName, detectedLanguage=excluded.detectedLanguage,
    durationMs=excluded.durationMs, wordCount=excluded.wordCount, createdAt=excluded.createdAt,
    asrComplete=excluded.asrComplete, audio_local_path=excluded.audio_local_path, audio_metadata=excluded.audio_metadata,
    audio_context=CASE WHEN NEW.policy='update' AND EXISTS
      (SELECT 1 FROM history_details WHERE id=excluded.id AND pending_source IS NOT NULL)
      THEN history.audio_context ELSE excluded.audio_context END;
  DELETE FROM history WHERE status IS NULL AND audio_local_path = NEW.audio_path;
  INSERT INTO history_details VALUES (json_extract(NEW.entry, '$.id'), json_remove(NEW.entry, '$.id', '$.status', '$.text', '$.transcript', '$.mode', '$.delivery', '$.command', '$.appName', '$.detectedLanguage', '$.durationMs', '$.wordCount', '$.createdAt', '$.asrComplete', '$.recordingId', '$.inputMode', '$.context'), json_type(NEW.entry,'$.context') IS NOT NULL OR NEW.source IS NOT NULL, NEW.source, NEW.digest)
  ON CONFLICT(id) DO UPDATE SET extra = excluded.extra, context_present = excluded.context_present,
    pending_source = CASE WHEN NEW.policy = 'update' THEN history_details.pending_source ELSE excluded.pending_source END,
    pending_digest = CASE WHEN NEW.policy = 'update' THEN history_details.pending_digest ELSE excluded.pending_digest END;
END;
-- statement
CREATE TABLE audio_modifications(path TEXT PRIMARY KEY, modified_ms INTEGER NOT NULL);
-- statement
CREATE VIEW write_audio(metadata, path) AS SELECT NULL,NULL WHERE 0;
-- statement
CREATE TRIGGER write_audio_row INSTEAD OF INSERT ON write_audio BEGIN
  INSERT OR REPLACE INTO audio_modifications VALUES(NEW.path,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER));
  UPDATE history SET audio_local_path = NEW.path, audio_metadata = NEW.metadata
    WHERE audio_local_path = NEW.path OR (audio_local_path IS NULL AND id = json_extract(NEW.metadata,'$.id'));
  INSERT INTO history(id, audio_local_path, audio_metadata)
    SELECT json_extract(NEW.metadata,'$.id'), NEW.path, NEW.metadata
    WHERE NOT EXISTS (SELECT 1 FROM history WHERE audio_local_path = NEW.path);
END;
-- statement
CREATE VIEW remove_audio(path) AS SELECT NULL WHERE 0;
-- statement
CREATE TRIGGER remove_audio_row INSTEAD OF INSERT ON remove_audio BEGIN
  DELETE FROM audio_modifications WHERE path=NEW.path;
  DELETE FROM history WHERE status IS NULL AND audio_local_path = NEW.path;
  UPDATE history SET audio_metadata = NULL, audio_local_path = NULL WHERE audio_local_path = NEW.path;
END;
-- statement
CREATE TRIGGER remove_history_row AFTER INSERT ON history_deletions BEGIN
  INSERT OR IGNORE INTO history(id, audio_local_path, audio_metadata)
    SELECT substr(audio_local_path,12,36), audio_local_path, audio_metadata FROM history
    WHERE id = NEW.id AND status IS NOT NULL AND audio_local_path IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM history sibling WHERE sibling.id <> NEW.id AND sibling.audio_local_path = history.audio_local_path);
  DELETE FROM history WHERE id = NEW.id AND status IS NOT NULL;
  DELETE FROM history_details WHERE id = NEW.id;
END;
-- statement
CREATE VIEW history_entries AS SELECT h.id, h.createdAt, json_remove(json_set(json_patch(extra,json_object('transcript', transcript, 'mode', CASE mode WHEN 'translation' THEN 'dictation' ELSE mode END, 'inputMode', mode, 'delivery', delivery, 'recordingId', substr(audio_local_path,12,length(audio_local_path)-21))),
    '$.id', h.id, '$.status', status, '$.text', text, '$.appName', appName,
    '$.detectedLanguage', detectedLanguage, '$.durationMs', durationMs, '$.wordCount', wordCount,
    '$.createdAt', createdAt, '$.command', json(command), '$.asrComplete',
    json(CASE asrComplete WHEN 1 THEN 'true' WHEN 0 THEN 'false' END), '$.context', json(audio_context)), CASE WHEN command IS NULL THEN '$.command' ELSE '$.id.absent' END,
    CASE WHEN asrComplete IS NULL THEN '$.asrComplete' ELSE '$.id.absent' END,
    CASE WHEN context_present=0 THEN '$.context' ELSE '$.id.absent' END) AS entry,
  d.pending_source, d.pending_digest FROM history h JOIN history_details d ON h.id = d.id WHERE status IS NOT NULL;
-- migration 0002_migration_ledger
CREATE TABLE schema_migrations_next(id TEXT NOT NULL PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT);
-- statement
INSERT INTO schema_migrations_next(id,checksum) SELECT '0001_initial_schema',checksum FROM schema_migrations WHERE version=1;
-- statement
DROP TABLE schema_migrations;
-- statement
ALTER TABLE schema_migrations_next RENAME TO schema_migrations;
