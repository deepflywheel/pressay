# Account SQLite schema

## History

| Local columns                                                                        | Purpose                                                                                                          |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `id`, `status`, `text`, `transcript`                                                 | Record identity, delivery status, result, and optional original transcript.                                      |
| `mode`, `delivery`, `command`                                                        | Task mode and command delivery intent and details.                                                               |
| `appName`, `detectedLanguage`, `durationMs`, `wordCount`, `createdAt`, `asrComplete` | Application, detected language, duration, task word count, creation time, and optional transcription completion. |
| `audio_context`, `audio_local_path`, `audio_metadata`                                | Encrypted audio context, path relative to the account directory, and recording metadata.                         |

When an updated history row points to a different recording, the previous recording keeps its own retention period.

## Schema migrations

Apply migrations in order and verify the SHA-256 of previously applied SQL.
Published migration IDs and SQL are immutable, including comments and formatting.

| Column       | Type                        | Purpose                                                                                |
| ------------ | --------------------------- | -------------------------------------------------------------------------------------- |
| `id`         | `TEXT NOT NULL PRIMARY KEY` | Sequential migration identity.                                                         |
| `checksum`   | `TEXT NOT NULL`             | SHA-256 of the SQL.                                                                    |
| `applied_at` | `TEXT`                      | Execution time. May be null for historical migrations whose execution time is unknown. |

## Keyboard dictionary log

The host app is the only dictionary writer. On Android, iOS and HarmonyOS, a keyboard appends a JSON object per line to the account's `dictionary.keyboard.jsonl`.

- A `learn` line contains `id`, `word`, `heardAs`, and `createdAt`. For an existing row, `entryId` identifies the target. For an existing live row, `previous` preserves its ordered pronunciations, including an empty list. Older lines remain readable.
- An `undo` line contains its own `id`, `createdAt`, and `targets` with one to three learning line IDs. Skip pending targets before insertion. For consumed targets, verify the current entry before restoring its readings or deleting the newly learned word. Persist consumed IDs with the updated entries so replay is idempotent.
- A `use` line tracks usage independently. Undo leaves usage and delivered text intact.
