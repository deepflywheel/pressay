/**
 * v3: A pure function assembly that freezes the view line by line.
 *
 * The server freezes each `sentence` message sentence (liveText main text color), `transcript` messages
 * Continuously carry two non-overlapping segments: `committedText` (fully confirmed original transcription) and `pendingText` (unstable tail).
 * Edit area display = Frozen script text (main color) + Unfrozen original transcription (secondary color).
 *
 * The length of rawText that is not frozen is obtained by cutting out the frozen sentences from committedText based on the number of characters.
 * No exact string matching required, server punctuation normalization will not cause the view to crash completely, the worst case is a slight color change.
 * Slight temporary deviation, the next sentence freezes and self-heals.
 */

export interface FrozenSentence {
  index: number;
  rawText: string;
  liveText: string;
  polished: boolean;
}

export interface LiveView {
  sentences: FrozenSentence[];
  /** Determined original transcript full text (from transcript.committedText). */
  committedRaw: string;
  /** Unstable tail (from transcript.pendingText), does not overlap with committedRaw. */
  pendingSegment: string;
  /** v6: Fully atomicized Raw/Formatted revisions accepted by the server. */
  revision: number;
  formattedSnapshot: string;
  acceptedRawChars: number;
  quality: 'formatted' | 'raw_recovery' | 'instruction';
}

export function emptyLiveView(): LiveView {
  return {
    sentences: [],
    committedRaw: '',
    pendingSegment: '',
    revision: 0,
    formattedSnapshot: '',
    acceptedRawChars: 0,
    quality: 'formatted',
  };
}

export function withDraftSnapshot(
  view: LiveView,
  snapshot: {
    revision: number;
    formattedText: string;
    acceptedRawChars: number;
    quality: 'formatted' | 'raw_recovery' | 'instruction';
  },
): LiveView {
  if (snapshot.revision <= view.revision) return view;
  return {
    ...view,
    revision: snapshot.revision,
    formattedSnapshot: snapshot.formattedText,
    acceptedRawChars: snapshot.acceptedRawChars,
    quality: snapshot.quality,
  };
}

/** Frozen and immutable: Duplicate indexes are directly ignored, and disordered data is re-arranged by index. */
export function withSentence(view: LiveView, sentence: FrozenSentence): LiveView {
  if (view.sentences.some((existing) => existing.index === sentence.index)) return view;
  const sentences = [...view.sentences, sentence].sort((a, b) => a.index - b.index);
  return { ...view, sentences };
}

/**
 * The protocol guarantees that `committedText` does not overlap with `pendingText`. The client only concatenates the segments, without slicing them.
 * "committed" and "pending" are still stored separately: the trimming of frozen statements only applies to "committed" ones.
 * Combining both into a single string and then cutting it will result in uneven lengths if the 'pending' status is included.
 */
export function withTranscript(
  view: LiveView,
  committedRaw: string,
  pendingSegment: string,
): LiveView {
  return { ...view, committedRaw, pendingSegment };
}

/** Content has been accepted in the editing area; the color is determined by the container based on whether the run is a final state. */
export function frozenLiveText(view: LiveView): string {
  if (view.revision > 0) return view.formattedSnapshot;
  return view.sentences.map((sentence) => sentence.liveText).join('');
}

/**
 * Unaccepted Raw tails in the editing area = Parts that have been finalized but not yet included in the revision + Unfinalized sections.
 * Unfinalized tails are not involved in trimming—otherwise, when the server's punctuation normalization causes uneven lengths,
 * The sentence being spoken will disappear entirely (appearing as the main text color in the editing area).
 */
export function unfrozenPartialText(view: LiveView): string {
  if (view.revision > 0) {
    const committedTail =
      view.committedRaw.length > view.acceptedRawChars
        ? view.committedRaw.slice(view.acceptedRawChars)
        : '';
    return committedTail + view.pendingSegment;
  }
  const frozenRawLength = view.sentences.reduce(
    (total, sentence) => total + sentence.rawText.length,
    0,
  );
  const committedTail =
    view.committedRaw.length > frozenRawLength ? view.committedRaw.slice(frozenRawLength) : '';
  return committedTail + view.pendingSegment;
}
