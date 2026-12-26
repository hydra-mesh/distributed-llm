import { StageError } from './model.ts'

export type Receiver = (
  peer: string,
  frame: Uint8Array,
  signal: AbortSignal,
) => Promise<Uint8Array>
/** Authenticated, point-to-point, one reply per request. A rejection may follow execution. */
export interface InferenceTransport {
  request: Receiver
  listen(handler: Receiver): () => void
  disconnected(handler: (peer: string) => void): () => void
}
type RoomPort = {
  request(
    topic: string,
    data: Uint8Array,
    options: { target: string; signal: AbortSignal; timeoutMs: number },
  ): Promise<unknown>
  handleRequest(
    topic: string,
    fn: (event: {
      peerId: string
      data: unknown
      signal: AbortSignal
    }) => Promise<Uint8Array>,
  ): () => void
  onPeer(
    fn: (event: { peer: { peerId: string }; type: string }) => void,
  ): () => void
}
function binary(data: unknown) {
  if (!(data instanceof Uint8Array) || data.length > 131072)
    throw new StageError('protocol', 'Invalid binary message')
  return data
}
/** Adapter for one inference service per peer-network Room. The app owns membership. */
export function peerNetwork(room: RoomPort): InferenceTransport {
  const topic = 'hydra-qwen-v1'
  return {
    async request(target, data, signal) {
      return binary(
        await room.request(topic, binary(data), {
          target,
          signal,
          timeoutMs: 60000,
        }),
      )
    },
    listen: (handler) =>
      room.handleRequest(topic, ({ peerId, data, signal }) =>
        handler(peerId, binary(data), signal),
      ),
    disconnected: (handler) =>
      room.onPeer(({ peer, type }) => {
        if (type === 'left') handler(peer.peerId)
      }),
  }
}

/** Deterministic structured-copy transport for local workers and fault injection. */
export function memoryNetwork() {
  const nodes = new Map<
    string,
    { receive?: Receiver; watch: Set<(peer: string) => void> }
  >()
  return (id: string): InferenceTransport & { close(): void } => {
    if (!id || nodes.has(id))
      throw new StageError('configuration', 'Invalid peer id')
    const node: { receive?: Receiver; watch: Set<(peer: string) => void> } = {
      watch: new Set(),
    }
    nodes.set(id, node)
    return {
      async request(peer, data, signal) {
        signal.throwIfAborted()
        const fn = nodes.get(peer)?.receive
        if (!fn || nodes.get(id) !== node)
          throw new StageError('unavailable', 'Disconnected')
        const reply = await fn(id, binary(data).slice(), signal)
        signal.throwIfAborted()
        return binary(reply).slice()
      },
      listen(fn) {
        if (node.receive)
          throw new StageError('busy', 'Listener already installed')
        node.receive = fn
        return () => {
          if (node.receive === fn) delete node.receive
        }
      },
      disconnected(fn) {
        node.watch.add(fn)
        return () => node.watch.delete(fn)
      },
      close() {
        if (nodes.get(id) !== node) return
        nodes.delete(id)
        node.watch.clear()
        for (const other of nodes.values())
          for (const fn of [...other.watch]) fn(id)
      },
    }
  }
}
