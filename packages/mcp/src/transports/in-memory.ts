import { type JsonRpcMessage, McpAbortError, McpConnectionClosedError } from "../protocol/jsonrpc.ts";
import { type McpTransport, type McpTransportSendOptions, TransportEvents } from "./transport.ts";

export class InMemoryTransport extends TransportEvents implements McpTransport {
	readonly supportsSingleSend = true;
	private peer: InMemoryTransport | undefined;
	private started = false;
	private closed = false;

	connectPeer(peer: InMemoryTransport): void {
		if (this.peer) throw new Error("In-memory MCP transport already has a peer");
		this.peer = peer;
	}

	async start(): Promise<void> {
		if (this.closed) throw new McpConnectionClosedError();
		this.started = true;
	}

	async send(message: JsonRpcMessage, { signal, consumePermit }: McpTransportSendOptions = {}): Promise<void> {
		if (!this.started || this.closed) throw new McpConnectionClosedError();
		const peer = this.peer;
		if (!peer?.started || peer.closed) throw new McpConnectionClosedError("In-memory MCP peer is not connected");
		const copy = structuredClone(message);
		if (signal?.aborted) throw new McpAbortError();
		consumePermit?.();
		queueMicrotask(() => peer.deliver(copy));
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		this.emitClose();
		await this.peer?.close();
	}

	/** Exposed so tests can simulate transport-level failures. */
	override emitError(error: unknown): void {
		super.emitError(error);
	}

	private deliver(message: JsonRpcMessage): void {
		if (this.closed) return;
		this.emitMessage(message);
	}
}

export function createInMemoryTransportPair(): { client: InMemoryTransport; server: InMemoryTransport } {
	const client = new InMemoryTransport();
	const server = new InMemoryTransport();
	client.connectPeer(server);
	server.connectPeer(client);
	return { client, server };
}
