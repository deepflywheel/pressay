import CodecParser, { type OggPage, type OpusHeader } from 'codec-parser';

/** Parsing a single continuous Ogg Opus; using a fixed 48kHz granule time base, independent of channels and input sampling rate. */
export function inspectOggOpus(
  audio: Uint8Array,
  allowPartial = false,
): {
  durationSamples48k: number;
  channels: number;
  inputSampleRate: number;
  channelMappingFamily: number;
  byteLength: number;
  sealed: boolean;
} {
  if (audio.length < 47 || String.fromCharCode(...audio.subarray(0, 4)) !== 'OggS')
    throw new Error('Invalid Ogg Opus audio');
  const parser = new CodecParser<OggPage>('audio/ogg', { enableLogging: false });
  const pages = parser.parseAll(audio);
  // parseAll will return rawData that is less than one page at the end; pages that are shorter than required cannot be included in the recoverable samples.
  const completePage = (page: OggPage): boolean => {
    const raw = page.rawData;
    const segments = raw[26];
    if (segments === undefined || raw.length < 27 + segments) return false;
    return (
      raw.length ===
      27 + segments + raw.subarray(27, 27 + segments).reduce((sum, value) => sum + value, 0)
    );
  };
  if (allowPartial && pages.length && !completePage(pages.at(-1)!)) pages.pop();
  if (pages.some((page) => !completePage(page))) throw new Error('Incomplete Ogg page');
  const first = pages[0];
  const last = pages.at(-1);
  if (!first?.isFirstPage || !last || first.pageSequenceNumber !== 0)
    throw new Error('Invalid Ogg Opus audio');
  let byteLength = 0;
  let header: OpusHeader | undefined;
  let decodedSamples48 = 0;
  let previousGranule = 0;
  for (const [index, page] of pages.entries()) {
    if (
      page.streamSerialNumber !== first.streamSerialNumber ||
      page.pageSequenceNumber !== index ||
      (index < pages.length - 1 && page.isLastPage)
    )
      throw new Error('Ogg recording continuity lost');
    const raw = page.rawData;
    if (!raw.length || !raw.every((value, offset) => value === audio[byteLength + offset]))
      throw new Error('Invalid Ogg page');
    byteLength += raw.length;
    for (const frame of page.codecFrames) {
      if (!frame || !('preSkip' in frame.header)) throw new Error('Invalid Opus frame');
      header = frame.header as OpusHeader;
      decodedSamples48 += header.frameSize * header.frameCount * 48;
    }
    const granule = Number(page.absoluteGranulePosition);
    if (!Number.isSafeInteger(granule) || granule < previousGranule || granule > decodedSamples48)
      throw new Error('Invalid Ogg granule');
    previousGranule = granule;
  }
  if (!header || (!allowPartial && (byteLength !== audio.length || !last.isLastPage)))
    throw new Error('Unsealed Ogg Opus audio');
  const samples48 = Number(last.absoluteGranulePosition) - header.preSkip;
  if (!Number.isSafeInteger(samples48) || samples48 < 0) throw new Error('Invalid Opus duration');
  return {
    durationSamples48k: samples48,
    channels: header.channels,
    inputSampleRate: header.inputSampleRate,
    channelMappingFamily: header.channelMappingFamily,
    byteLength,
    sealed: last.isLastPage,
  };
}
