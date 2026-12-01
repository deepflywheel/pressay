import { z } from 'zod';

/**
 * Unique editing language allowed for model output.
 *
 * The position of the triplet is fixed as [operation, exactTarget, content]. All targets are relative to the same document.
 * Base snapshot: Location, parsing, uniqueness, overlap, and atomic applications are all mechanically completed by this document.
 */
export const EXACT_TEXT_PATCH_OPERATION_SCHEMA = z.enum([
  'replace',
  'delete',
  'insert_before',
  'insert_after',
]);

export const EXACT_TEXT_PATCH_EDIT_SCHEMA = z.tuple([
  EXACT_TEXT_PATCH_OPERATION_SCHEMA,
  z.string(),
  z.string(),
]);

export const EXACT_TEXT_PATCH_SCHEMA = z.array(EXACT_TEXT_PATCH_EDIT_SCHEMA).max(128);
export const EXACT_TEXT_PATCH_WIRE_SCHEMA = z.union([
  EXACT_TEXT_PATCH_EDIT_SCHEMA,
  EXACT_TEXT_PATCH_SCHEMA,
]);

export type ExactTextPatchOperation = z.infer<typeof EXACT_TEXT_PATCH_OPERATION_SCHEMA>;
export type ExactTextPatchEdit = z.infer<typeof EXACT_TEXT_PATCH_EDIT_SCHEMA>;
export type ExactTextPatch = z.infer<typeof EXACT_TEXT_PATCH_SCHEMA>;

export const PATCH_BOF = '<BOF>';
export const PATCH_EOF = '<EOF>';

/** The unique upgrade operation name for limited context rounds; the server does not generate logs, so the same sentence is forwarded for the complete context rounds. */
export const BOUNDED_ESCALATION_OPERATION = 'need_full_context';

export type BoundedPatchDecision =
  | { readonly kind: 'patch'; readonly patch: ExactTextPatch }
  | { readonly kind: 'escalate'; readonly reason: string };

/**
 * Parsing context for limited context round anchor points: When the target is not unique in the complete snapshot, it is determined based on the tail window or candidate segments.
 * Known location machine disambiguation. This is not fuzzy matching—location resolution is completely deterministic, failure results in rejection.
 */
export interface BoundedAnchorContext {
  /** Starting offset of the tail window in the complete snapshot. */
  readonly tailStart: number;
  /** The server has verified that the only candidate segment in the snapshot is unique. */
  readonly candidates: readonly string[];
}

export type PatchRejectionCode =
  | 'invalid_json'
  | 'invalid_shape'
  | 'invalid_rest'
  | 'invalid_content'
  | 'missing_target'
  | 'ambiguous_target'
  | 'overlapping_edits'
  | 'unconsumed_raw'
  | 'missing_structure_marker'
  | 'destructive_change'
  | 'invented_fact'
  | 'unmerged_continuation'
  | 'excessive_growth'
  | 'misordered_structure'
  | 'malformed_surface'
  | 'conflicting_boundary_punctuation'
  | 'result_too_large';

export class PatchRejectedError extends Error {
  constructor(
    readonly code: PatchRejectionCode,
    message: string,
  ) {
    super(message);
    this.name = 'PatchRejectedError';
  }
}

interface LocatedEdit {
  readonly edit: ExactTextPatchEdit;
  readonly start: number;
  readonly end: number;
  readonly insertionPoint: number | null;
}

export interface AppliedPatch {
  readonly text: string;
  readonly edits: ExactTextPatch;
}

/** Strictly read the top-level JSON array; Markdown fences, descriptive text, and object packaging are rejected. */
export function parseExactTextPatch(output: string): ExactTextPatch {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new PatchRejectedError('invalid_json', '输出不是合法 JSON');
  }
  const result = EXACT_TEXT_PATCH_WIRE_SCHEMA.safeParse(parsed);
  if (!result.success) {
    throw new PatchRejectedError('invalid_shape', '输出不是 Exact-Text Anchored Patch 三元组数组');
  }
  if (typeof result.data[0] === 'string') return [result.data as ExactTextPatchEdit];
  return result.data as ExactTextPatch;
}

/**
 * Limited context-based output parsing: `need_full_context` triples (including cases mixed from multiple editing batches) are uniformly classified as
 * Upgrade request; the rest follows the standard Patch wire parsing.
 */
export function parseBoundedPatchOutput(output: string): BoundedPatchDecision {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new PatchRejectedError('invalid_json', '输出不是合法 JSON');
  }
  const reason = extractEscalationReason(parsed);
  if (reason !== null) return { kind: 'escalate', reason };
  const result = EXACT_TEXT_PATCH_WIRE_SCHEMA.safeParse(parsed);
  if (!result.success) {
    throw new PatchRejectedError('invalid_shape', '输出不是 Exact-Text Anchored Patch 三元组数组');
  }
  if (typeof result.data[0] === 'string') {
    return { kind: 'patch', patch: [result.data as ExactTextPatchEdit] };
  }
  return { kind: 'patch', patch: result.data as ExactTextPatch };
}

function extractEscalationReason(parsed: unknown): string | null {
  if (!Array.isArray(parsed)) return null;
  const triples: unknown[] = typeof parsed[0] === 'string' ? [parsed] : parsed;
  for (const triple of triples) {
    if (
      Array.isArray(triple) &&
      triple[0] === BOUNDED_ESCALATION_OPERATION &&
      typeof triple[1] === 'string'
    ) {
      return triple[1];
    }
  }
  return null;
}

/**
 * Precise verification and atomic application of a batch of edits.
 *
 * The reserved anchor points <BOF>/<EOF> represent the definite document boundaries.
 * Replace/delete must still accurately reference the non-empty original text.
 */
export function applyExactTextPatch(
  baseText: string,
  patch: ExactTextPatch,
  maxResultChars = 100_000,
  anchorContext?: BoundedAnchorContext,
): AppliedPatch {
  const located = patch.map((edit) => locateEdit(baseText, edit, anchorContext));
  assertNonOverlapping(located);

  let result = baseText;
  for (const item of [...located].sort(compareForReverseApplication)) {
    const [operation, _target, content] = item.edit;
    if (operation === 'replace') {
      result = `${result.slice(0, item.start)}${content}${result.slice(item.end)}`;
    } else if (operation === 'delete') {
      result = `${result.slice(0, item.start)}${result.slice(item.end)}`;
    } else {
      const point = item.insertionPoint ?? item.start;
      result = `${result.slice(0, point)}${content}${result.slice(point)}`;
    }
  }

  if (result.length > maxResultChars) {
    throw new PatchRejectedError('result_too_large', 'Patch 结果超过单次口述容量');
  }
  return { text: result, edits: patch };
}

function locateEdit(
  baseText: string,
  edit: ExactTextPatchEdit,
  anchorContext?: BoundedAnchorContext,
): LocatedEdit {
  const [operation, target, content] = edit;
  if (operation === 'delete' && content !== '') {
    throw new PatchRejectedError('invalid_content', 'delete 的 content 必须为空字符串');
  }
  if (operation === 'replace' && content === '') {
    throw new PatchRejectedError('invalid_content', '空 replacement 必须使用 delete');
  }
  if ((operation === 'insert_before' || operation === 'insert_after') && content === '') {
    throw new PatchRejectedError('invalid_content', 'insert 的 content 不得为空');
  }

  if (target === '') {
    throw new PatchRejectedError('missing_target', '空 target 不是有效锚点，应使用 <BOF> 或 <EOF>');
  }
  if (target === PATCH_BOF || target === PATCH_EOF) {
    if (target === PATCH_BOF && operation === 'insert_before') {
      return { edit, start: 0, end: 0, insertionPoint: 0 };
    }
    if (target === PATCH_EOF && operation === 'insert_after') {
      return {
        edit,
        start: baseText.length,
        end: baseText.length,
        insertionPoint: baseText.length,
      };
    }
    throw new PatchRejectedError('invalid_content', '文档边界锚点与 operation 不匹配');
  }

  const first = baseText.indexOf(target);
  if (first < 0) throw new PatchRejectedError('missing_target', 'target 不存在于当前快照');
  let start = first;
  if (baseText.indexOf(target, first + 1) >= 0) {
    if (!anchorContext) {
      throw new PatchRejectedError('ambiguous_target', 'target 在当前快照中不唯一');
    }
    start = resolveAmbiguousAnchor(baseText, target, anchorContext);
  }
  const end = start + target.length;
  const insertionPoint =
    operation === 'insert_before' ? start : operation === 'insert_after' ? end : null;
  return { edit, start, end, insertionPoint };
}

/**
 * When the target appears repeatedly throughout the text, it will be resolved by the known location: the unique hit within the tail window → take the position of the tail window.
 * Otherwise, if the candidate segment contains only one matching case → take the segment position. If neither can be uniquely determined, reject it.
 */
function resolveAmbiguousAnchor(
  baseText: string,
  target: string,
  context: BoundedAnchorContext,
): number {
  const tailMatches = occurrencePositions(baseText, target).filter(
    (position) => position >= context.tailStart,
  );
  if (tailMatches.length === 1) return tailMatches[0]!;
  const candidatePositions: number[] = [];
  for (const candidate of context.candidates) {
    const candidateStart = baseText.indexOf(candidate);
    if (candidateStart < 0 || baseText.indexOf(candidate, candidateStart + 1) >= 0) continue;
    const inner = occurrencePositions(candidate, target);
    if (inner.length === 1) candidatePositions.push(candidateStart + inner[0]!);
  }
  const unique = [...new Set(candidatePositions)];
  if (unique.length === 1) return unique[0]!;
  throw new PatchRejectedError('ambiguous_target', 'target 在当前快照中不唯一');
}

function occurrencePositions(text: string, needle: string): number[] {
  const positions: number[] = [];
  let offset = 0;
  while ((offset = text.indexOf(needle, offset)) >= 0) {
    positions.push(offset);
    offset += Math.max(1, needle.length);
  }
  return positions;
}

function assertNonOverlapping(edits: readonly LocatedEdit[]): void {
  for (let leftIndex = 0; leftIndex < edits.length; leftIndex += 1) {
    const left = edits[leftIndex]!;
    for (let rightIndex = leftIndex + 1; rightIndex < edits.length; rightIndex += 1) {
      const right = edits[rightIndex]!;
      if (editsConflict(left, right)) {
        throw new PatchRejectedError('overlapping_edits', '多项编辑的目标或插入点相互重叠');
      }
    }
  }
}

function editsConflict(left: LocatedEdit, right: LocatedEdit): boolean {
  const leftInsert = left.insertionPoint;
  const rightInsert = right.insertionPoint;
  if (leftInsert !== null && rightInsert !== null) return leftInsert === rightInsert;
  // Insertions that exactly fall on the replace/delete boundary have definite semantics; those that fall within the range are rejected.
  if (leftInsert !== null) return leftInsert > right.start && leftInsert < right.end;
  if (rightInsert !== null) return rightInsert > left.start && rightInsert < left.end;
  return left.start < right.end && right.start < left.end;
}

/** The structure with the same offset has theoretically been rejected by conflict checking; secondary sorting only ensures complete certainty in implementation. */
function compareForReverseApplication(left: LocatedEdit, right: LocatedEdit): number {
  const leftPoint = left.insertionPoint ?? left.start;
  const rightPoint = right.insertionPoint ?? right.start;
  return rightPoint - leftPoint || right.end - left.end;
}
