# Model storage and file-storage integration

Import **`@hydra-mesh/distributed-llm/storage`** for the [public types](types.ts), [factory](index.ts), `StorageError` and `verifyBlob`. The module has no inference, WASM, transport or Hydra dependencies. The browser store uses OPFS in a secure context and coordinates cooperating tabs and dedicated workers with Web Locks.

## Minimal consumer

```js
import { createModelStorage } from '@hydra-mesh/distributed-llm/storage'

const storage = createModelStorage()
if (!(await storage.capabilities()).available) throw Error('Use a temporary local file')

for await (const artifact of storage.list()) {
  if (artifact.state !== 'available') continue
  const metadata = await storage.stat(artifact.id)
  if (!metadata || metadata.bytes < 4) continue
  const lease = await storage.open(metadata.id, { verify: false })
  try {
    console.log(new TextDecoder().decode(await lease.read(0, 4)))
  } finally {
    await lease.close()
  }
}
```

The header above is **unverified**. Use default verification before trusting weights. The [complete JS consumer](../../tests/storage-example.mjs) imports an external File, enumerates metadata, reads a header, streams all bytes under backpressure, generates using a verified lease, disposes the session and safely removes the test artifact. Run it on a disposable origin via `node tests/storage-consumer.mjs` after the setup below.

## Ownership and model identity

| Contract | Meaning |
|---|---|
| `ModelArtifact.id` and `sha256` | Same 64 lowercase hex characters. One digest identifies one physical file regardless of its source. |
| `LogicalModel` | Application manifest with model name, revision and ordered shard IDs. Several configurations can reuse one ID. |
| `filename`, `model`, `revision`, `format`, `quantization`, `relatedIds` | Descriptive import labels. Format defaults to `gguf` by suffix or `binary`. Related IDs are advisory, up to 256. Select public labels of 1–256 characters. Avoid private filenames, paths, prompts, tokens and URLs. |
| `state` and `bytes` | Available means the manifest matches the physical size. Incomplete includes missing, invalid or interrupted pairs. Bytes reports the actual data length, zero if absent. |
| `verifiedAt` | Epoch milliseconds at import. A verified open updates this timestamp on its handle only. Same-length corruption requires a fresh digest check. |
| `activeLeases` | Snapshot of shared locks including opens in progress. Only exclusive lock acquisition grants deletion rights. |

The store is the **sole writer** for its directory. Other same-origin code can bypass Web Locks and even clear origin storage. Treat the whole origin as a trust boundary. No automatic migration or mirroring of historical lab files, foreign wllama caches or user files. Avoid running multiple independent cache owners for the same model. A separate cache can lend a Blob for temporary use while its own owner protects that file.

## Loading, importing and sharing

```ts
import { createModelStorage, type LogicalModel, type ModelSource } from '@hydra-mesh/distributed-llm/storage'
import { loadLocal } from '@hydra-mesh/distributed-llm/local'

const storage = createModelStorage()

export async function receive(source: ModelSource, bytes: number, sha256: string, signal: AbortSignal) {
  return storage.import(source, { filename: 'weights.gguf', bytes, sha256, signal })
}

export function cached(model: LogicalModel) {
  return loadLocal({ model: { storage, ids: model.ids } })
}

export function temporary(files: File[]) {
  return loadLocal({ model: files })
}
```

- **Temporary** files and ordered Blob arrays bypass storage. Use `verifyBlob(file, { bytes, sha256, signal, progress })` to validate before loading. It resolves to the computed digest. Always call `session.dispose()` in a `finally` block.
- **Import** requires a positive safe byte count. Provide a trusted SHA-256 for any external data. For an unpinned Blob or File the store computes the ID in an extra pass. This establishes identity only. Stream and random-access imports require the expected digest. A provider must deliver exactly each requested range, at most 1 MiB, and respect its AbortSignal. Do not mutate enqueued chunks.
- **Peer transfers** stay in the application. After consent pass the incoming byte stream or a range provider to `import`. Forward the same abort signal to the transport. Import owns the stream after validation and may cancel it on failure. Each accepted write applies backpressure. Progress reports cumulative bytes consumed in the write pass. Completion means the import promise resolved. Only publish a logical manifest after all its files succeed.
- **Cached inference** verifies every shard before handing out its borrowed Blob. The session keeps all leases through teardown, including on partial startup failure. Concurrent readers can share a file. Competing imports and removals reject with `BUSY`. Before starting a large remote transfer check the expected digest with `stat`. The store does not deduplicate network requests. Explicit re-import refreshes bytes and labels under the same ID and can need a full file of staging quota.

The same handle implements the [distributed stage](../distributed/endpoint.ts) range source. For the pinned Qwen stage only, a caller can use `storage.open(id, { verify: false })` and pass the handle as `source`. The stage worker verifies each assigned tensor group against the built-in manifest. Keep the handle open through the full coordinator call or helper lifetime. A peer service must verify the whole file before disclosing bytes and separately authorize each peer and range.

## Adapter handover

Map the [file-storage proposal](https://github.com/hydra-mesh/file-storage/blob/2b8194da987256ef4e55bc83adcfd5376055b9cd/API.md) to this boundary.

1. Register a provider namespace in your catalog. Index each physical artifact by digest, using that digest as its immutable content version. Keep aliases, roles, pins, references and retention outside this store. Use `list()` as a changing inventory and `stat(id)` for a fresh lookup. Both read only file descriptors, lock counts and bounded sidecars (32 KiB maximum). They perform no network requests.
2. Keep the handle alive until the consumer or transfer ends. `read(offset, length, {signal})` returns owned bytes. `readInto(offset, target, {signal})` copies an exact range, including one intermediate allocation. To implement short reads at EOF, pass a subarray limited to the remaining bytes. All offsets and lengths are nonnegative safe integers. Both reads reject beyond EOF and above 16 MiB.
3. Convert an exclusive interval `[start, end)` to `stream({offset:start, length:end-start, signal})`. Pulls read at most 1 MiB each. Aborting, cancelling or draining a stream leaves the lease with the caller. Await `close()` in `finally`. It is idempotent and invalidates subsequent operations and pending reads. A borrowed `blob()` cannot be revoked. Never use it after release or promise a standalone snapshot without retaining the lease.
4. To reclaim a file, check pins, references and consent in your catalog first. Then call `remove(id)`. Removing a missing ID succeeds. A full reset requires enumerating **this provider only**, individually removing eligible IDs and reporting blocked entries. No blanket clear, cross-provider transaction, auto-eviction, persistent grant, partial update or resumable writer is exported.

## Failure handling

`capabilities()` writes, reopens and removes a one-byte probe. It reports point-in-time availability. A failure does not prove that cached files have vanished. `stat` returns `undefined` only for missing data and metadata. Failures reject with `StorageError` or throw synchronously when constructing an invalid stream.

| Code | Recommended action |
|---|---|
| `BUSY` | Retry after the writer or final reader releases its lease. The browser releases locks after tab or worker termination. |
| `CANCELLED` | Acquire a new source and restart from zero. Pending native I/O may finish first. |
| `INTEGRITY`, `NOT_FOUND` | Refresh inventory, then re-import the exact artifact if needed. No automatic downloads. |
| `QUOTA` | Check available storage and explicitly reclaim eligible files. |
| `UNSUPPORTED` | Offer a local temporary File when OPFS, permission or locking is unavailable. |
| `INVALID`, `CLOSED` | Correct options, range, digest or handle lifetime. |
| `IO` | Recheck the entry after a provider or filesystem error. Keep nested causes private. |

A transactional OPFS writer closes only after the stream length and digest match. The store checks the committed size, then publishes metadata separately. **No atomic pair guarantee.** Cancellation is honored through the last pre-close check. A lost response or crash after close can leave a valid file with old labels or an incomplete entry. Re-open with verification before reuse. Quota errors and interruption before commit preserve a prior valid version under normal browser operation. Deletion removes metadata first. Browser eviction and power loss can discard either component.

## Qualification

```sh
npm ci
npx playwright install --with-deps chromium firefox webkit
node --test tests/storage.test.mjs
STORAGE_SEED=17321 STORAGE_RUNS=2048 node --test tests/storage.test.mjs
node tests/storage-browser.mjs
python3 lab/fetch.py q4
node tests/storage-consumer.mjs
node tests/storage-benchmark.mjs
```

See [measurements, storage comparisons and regression evidence](../../tests/storage-results.md). The last two commands use the Q4 fixture on loopback. The other tests require no model download.
