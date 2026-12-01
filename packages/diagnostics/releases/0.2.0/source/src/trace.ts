export type DiagnosticsTraceContext = {
  traceId: string;
  spanId: string;
  parentSpanId?: string | null;
  tracestate?: string;
  traceFlags?: number;
};

const TRACEPARENT_HEADER = 'traceparent';
const TRACESTATE_HEADER = 'tracestate';
const TRACE_ID_BYTES = 16;
const SPAN_ID_BYTES = 8;
const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

type CarrierValue = string | readonly string[] | number | undefined | null;
type TraceCarrier = Record<string, CarrierValue>;

function withTracestate(
  context: DiagnosticsTraceContext,
  tracestate: string | undefined
): DiagnosticsTraceContext {
  if (!tracestate) return context;
  context.tracestate = tracestate;
  return context;
}

function normalizeTraceId(value?: string): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized &&
    /^[0-9a-f]{32}$/.test(normalized) &&
    !/^0{32}$/.test(normalized)
    ? normalized
    : null;
}

function normalizeSpanId(value?: string | null): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized &&
    /^[0-9a-f]{16}$/.test(normalized) &&
    !/^0{16}$/.test(normalized)
    ? normalized
    : null;
}

/** Creates or normalizes a context without changing a valid supplied span. */
export function createTraceContext(
  seed: Partial<DiagnosticsTraceContext> = {}
): DiagnosticsTraceContext {
  return withTracestate(
    {
      traceId: normalizeTraceId(seed.traceId) ?? createHexId(TRACE_ID_BYTES),
      spanId: normalizeSpanId(seed.spanId) ?? createHexId(SPAN_ID_BYTES),
      parentSpanId: normalizeSpanId(seed.parentSpanId) ?? null,
      traceFlags: seed.traceFlags ?? 1,
    },
    seed.tracestate
  );
}

export function createRootTraceContext(): DiagnosticsTraceContext {
  return createTraceContext();
}

export function createChildTraceContext(
  parent?: Partial<DiagnosticsTraceContext> | null,
  patch: Partial<DiagnosticsTraceContext> = {}
): DiagnosticsTraceContext {
  if (!parent?.traceId || !parent.spanId) {
    return createTraceContext({ ...parent, ...patch });
  }

  return createTraceContext({
    traceId: parent.traceId,
    spanId: patch.spanId,
    parentSpanId: patch.parentSpanId ?? parent.spanId,
    traceFlags: patch.traceFlags ?? parent.traceFlags ?? 1,
    tracestate: patch.tracestate ?? parent.tracestate,
  });
}

export function parseTraceparent(
  value: string | readonly string[] | undefined | null,
  tracestate?: string | readonly string[] | undefined | null
): DiagnosticsTraceContext | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return null;
  const match = TRACEPARENT_PATTERN.exec(raw.trim());
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const state = Array.isArray(tracestate) ? tracestate[0] : tracestate;
  return createTraceContext({
    traceId: match[1],
    spanId: match[2],
    traceFlags: Number.parseInt(match[3], 16),
    ...(state ? { tracestate: state } : {}),
  });
}

export function formatTraceparent(
  context: Partial<DiagnosticsTraceContext>
): string {
  const normalized = createTraceContext(context);
  const flags = (normalized.traceFlags ?? 1).toString(16).padStart(2, '0');
  return `00-${normalized.traceId}-${normalized.spanId}-${flags}`;
}

export function injectTraceContext(
  context: Partial<DiagnosticsTraceContext>,
  carrier: Record<string, string> = {}
): Record<string, string> {
  const normalized = createTraceContext(context);
  carrier[TRACEPARENT_HEADER] = formatTraceparent(normalized);
  if (normalized.tracestate) {
    carrier[TRACESTATE_HEADER] = normalized.tracestate;
  }
  return carrier;
}

export function extractTraceContext(
  carrier: TraceCarrier | Headers
): DiagnosticsTraceContext | null {
  const traceparent =
    carrier instanceof Headers
      ? carrier.get(TRACEPARENT_HEADER)
      : readCarrierValue(carrier, TRACEPARENT_HEADER);
  const tracestate =
    carrier instanceof Headers
      ? carrier.get(TRACESTATE_HEADER)
      : readCarrierValue(carrier, TRACESTATE_HEADER);
  return parseTraceparent(traceparent, tracestate);
}

function readCarrierValue(
  carrier: TraceCarrier,
  headerName: string
): string | undefined {
  const key = Object.keys(carrier).find(
    (candidate) => candidate.toLowerCase() === headerName
  );
  if (!key) return undefined;
  const value = carrier[key];
  if (Array.isArray(value)) return value[0];
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

function createHexId(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
}

export const TRACE_HEADERS = {
  traceparent: TRACEPARENT_HEADER,
  tracestate: TRACESTATE_HEADER,
} as const;
