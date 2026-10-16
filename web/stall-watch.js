// Notices a batch that has stopped moving and restarts its worker chain.
//
// Generation runs as a chain of background rounds. If one dies, the batch sits "pending" and
// nothing moves. The page already polls the batch's status every few seconds; call check(st)
// with each status. When the numbers have not changed for stallMs while models are still
// waiting, it asks the server to start a fresh chain ("resume_chain"). The server refuses
// while a live chain still holds the batch, so a slow batch is never doubled up.

export function stallWatch({ call, batchId, airtableBatchId = "", createdBy = "", stallMs = 240000, now = Date.now }) {
  let sig = null;
  let since = now();
  return async function check(st) {
    if (!st || Number(st.pending) === 0) return false;
    const next = JSON.stringify([st.generated, st.failed, st.pending, st.collections ?? null]);
    const t = now();
    if (next !== sig) { sig = next; since = t; return false; }
    if (t - since < stallMs) return false;
    since = t; // wait a full stall period again before the next attempt
    try {
      const r = await call({ action: "resume_chain", batch_id: batchId, airtable_batch_id: airtableBatchId, created_by: createdBy });
      return r?.resumed === true;
    } catch {
      return false; // a failed nudge must never break the progress view
    }
  };
}
