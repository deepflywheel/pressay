import { sanitizeDevlogRecord } from './event.js';
import {
  decodeDevlogRecord,
  type DevlogRecord,
  type DevlogWriter,
} from './schema.js';

export type MemoryDevlogWriter = {
  writer: DevlogWriter;
  getRecords: () => DevlogRecord[];
  getStats: () => { accepted: number; dropped: number; rejected: number };
  flush: () => string;
  clear: () => void;
};

export function createMemoryDevlogWriter(limit = 1000): MemoryDevlogWriter {
  const records: DevlogRecord[] = [];
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1000;
  const stats = { accepted: 0, dropped: 0, rejected: 0 };

  return {
    writer: (record) => {
      const decoded = decodeDevlogRecord(record);
      if (!decoded.ok) {
        stats.rejected += 1;
        return;
      }
      const rebuilt = sanitizeDevlogRecord(decoded.record);
      const safe = decodeDevlogRecord(rebuilt);
      if (!safe.ok) {
        stats.rejected += 1;
        return;
      }
      records.push(safe.record);
      stats.accepted += 1;
      if (records.length > safeLimit) {
        const dropped = records.length - safeLimit;
        records.splice(0, dropped);
        stats.dropped += dropped;
      }
    },
    getRecords: () => [...records],
    getStats: () => ({ ...stats }),
    flush: () => records.map((record) => JSON.stringify(record)).join('\n'),
    clear: () => {
      records.length = 0;
    },
  };
}
