import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSafeDiagnosticsAttributes,
  sanitizeDiagnosticsAttributes,
  sanitizeDiagnosticsValue,
  summarizeDiagnosticsUrl,
} from './redaction.js';

test('allows only classified safe scalars', () => {
  assert.deepEqual(
    sanitizeDiagnosticsAttributes({
      retry_count: 2,
      duration_ms: 42,
      is_final: true,
      failure_reason: 'network_timeout',
      queue_depth_bucket: '1-5',
      input_tokens: 2_048,
      draft_revision: 12,
      prefill_ms: 320,
      draft_quality: 'formatted',
      patch_rejection: 'missing_target',
      payload_hash: 'a'.repeat(64),
    }),
    {
      retry_count: 2,
      duration_ms: 42,
      is_final: true,
      failure_reason: 'network_timeout',
      queue_depth_bucket: '1-5',
      input_tokens: 2_048,
      draft_revision: 12,
      prefill_ms: 320,
      draft_quality: 'formatted',
      patch_rejection: 'missing_target',
      payload_hash: 'a'.repeat(64),
    }
  );
});

test('omits arbitrary free text regardless of field aliases', () => {
  const attributes = sanitizeDiagnosticsAttributes({
    utterance: '用户正文',
    renamed_field: '用户正文',
    arbitrary_reason: 'This is still free text',
    another_status: '完成 状态',
    completion_code: '答案内容',
    safe: 'visible',
  });
  assert.equal(attributes, undefined);
});

test('omits nested objects, arrays, nulls, errors, and binary values', () => {
  assert.equal(
    sanitizeDiagnosticsAttributes({
      result_status: { nested: 'completed' },
      source_kind: ['microphone', 'system'],
      retry_count: [1, 2],
      has_audio: null,
      failure_reason: new Error('private'),
      audio_bytes: new Uint8Array([1, 2, 3]),
    }),
    undefined
  );
});

test('rejects case and unicode key bypasses', () => {
  assert.equal(
    sanitizeDiagnosticsAttributes({
      Utterance: 'hello',
      FAILURE_REASON: 'network_timeout',
      '失败_reason': 'network_timeout',
      'safe\u212aind': 'completed',
    }),
    undefined
  );
});

test('requires value types to match the key class', () => {
  assert.equal(
    sanitizeDiagnosticsAttributes({
      retry_count: 'two',
      failure_reason: 2,
      is_final: 'true',
      arbitrary_number: 42,
      arbitrary_flag: true,
      payload_hash: 'not-a-controlled-hash',
    }),
    undefined
  );
});

test('sensitive aliases are omitted even when values look controlled', () => {
  assert.equal(
    sanitizeDiagnosticsAttributes({
      access_token_status: 'present',
      user_id_type: 'opaque',
      exception_message_reason: 'timeout',
    }),
    undefined
  );
});

test('allows explicit non-content summaries without preserving raw content', () => {
  assert.deepEqual(
    sanitizeDiagnosticsAttributes({
      transcript: 'private words',
      audio: 'raw bytes',
      transcript_count: 20,
      audio_bytes: 4,
      payload_hash: 'b'.repeat(64),
    }),
    {
      transcript_count: 20,
      audio_bytes: 4,
      payload_hash: 'b'.repeat(64),
    }
  );
});

test('strict attribute validation uses the same grammar', () => {
  assert.equal(
    isSafeDiagnosticsAttributes({ status: 'completed', result_count: 2 }),
    true
  );
  assert.equal(isSafeDiagnosticsAttributes({ status: 'free text sentence' }), false);
  assert.equal(isSafeDiagnosticsAttributes({ result: ['nested'] }), false);
  assert.equal(sanitizeDiagnosticsValue('completed', 'status'), 'completed');
  assert.equal(sanitizeDiagnosticsValue('private body', 'status'), undefined);
});

test('summarizes URLs without credentials, query, or hash', () => {
  assert.equal(
    summarizeDiagnosticsUrl('https://user:secret@example.com/path?q=private#x'),
    'https://example.com/path'
  );
  assert.equal(summarizeDiagnosticsUrl('https://% token=secret'), '[redacted-url]');
});
