// =============================================================
// _shared/item-queue.ts · Generation Items rows, written to Airtable in groups.
//
// listing-api used to create one Generation Items row per API call: a 78-model batch was 78
// calls, and this base's free plan allows 1,000 API calls a month. Rows are now queued per batch
// and sent `size` at a time (Airtable accepts up to 10 per call). The caller flushes at the end of
// every round, so nothing waits longer than a round.
//
// A group that Airtable rejects (one bad row fails the whole call) is retried row by row, so one
// bad row costs only itself. Only erasable TypeScript here: the tests import this file in Node.
// =============================================================

export type Row = Record<string, unknown>;
export type Sender = (rows: Row[]) => Promise<unknown>;
export type OnError = (what: string, err: unknown) => unknown;
type Queued = { what: string; fields: Row };

export class ItemQueue {
  rows: Map<string, Queued[]> = new Map();
  send: Sender;
  size: number;
  onError: OnError;

  constructor(send: Sender, size: number, onError: OnError) {
    this.send = send;
    this.size = Math.max(1, Math.min(10, size));
    this.onError = onError;
  }

  // Queue one row under `key` (the batch). Sends a full group straight away.
  add(key: string, what: string, fields: Row): Promise<void> {
    const q = this.rows.get(key) ?? [];
    q.push({ what, fields });
    this.rows.set(key, q);
    return q.length >= this.size ? this.flush(key) : Promise.resolve();
  }

  pending(key: string): number {
    return this.rows.get(key)?.length ?? 0;
  }

  // Send everything queued under `key`, `size` rows per call.
  async flush(key: string): Promise<void> {
    const q = this.rows.get(key) ?? [];
    this.rows.delete(key);
    for (let i = 0; i < q.length; i += this.size) {
      const group = q.slice(i, i + this.size);
      try {
        await this.send(group.map((g) => g.fields));
      } catch (_err) {
        // one bad row fails the whole call: write the group's rows one by one
        for (const g of group) {
          try {
            await this.send([g.fields]);
          } catch (err) {
            await this.onError(g.what, err);
          }
        }
      }
    }
  }
}
