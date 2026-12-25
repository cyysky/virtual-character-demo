export type Progress = (fraction: number) => void;

/** Plain download with progress. The browser's normal cache keeps the files for later visits. */
export async function loadAsset(path: string, onProgress?: Progress): Promise<{ data: ArrayBuffer; from: "network" }> {
  const r = await fetch(`assets${path}`);
  if (!r.ok || !r.body) throw new Error(`${path} could not be loaded (${r.status})`);
  const total = Number(r.headers.get("Content-Length")) || 0, parts: Uint8Array<ArrayBuffer>[] = [], rd = r.body.getReader();
  for (let got = 0; ; ) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress?.(Math.min(1, got / total));
  }
  return { data: await new Blob(parts).arrayBuffer(), from: "network" };
}
