// Per-stage timings, for reporting how long each pipeline step takes. Off unless RNFP_TIMINGS names a CSV file; then
// every stage that actually runs (cached stages are skipped) appends one row:
//   kind,item,stage,ms,ok,shared
// kind: library | app (or what the caller passes), item: name@version or the APK file name, ok: true/false,
// shared: how many items one run of the stage served (bundle: one Metro run for a batch; ms is then the batch time
// divided by it, so the mean per item is still the mean of the column). Never changes any result.

import fs from "node:fs";

let current = { kind: "", item: "" };

export function timingItem(kind, item) {
  current = { kind, item };
}

export function recordTiming(stage, ms, ok, { kind, item } = current, shared = 1) {
  const file = process.env.RNFP_TIMINGS;
  if (!file) return;
  if (!fs.existsSync(file)) fs.writeFileSync(file, "kind,item,stage,ms,ok,shared\n");
  fs.appendFileSync(file, `${kind},"${String(item).replace(/"/g, '""')}",${stage},${Math.round(ms)},${ok},${shared}\n`);
}
