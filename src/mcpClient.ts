import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: number | null;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export class TerenoStdioMcpClient {
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, (msg: JsonRpcResponse) => void>();

  constructor(options?: { wallet?: string; apiKey?: string; baseUrl?: string }) {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const binPath = path.resolve(__dirname, "..", "node_modules", "tereno-mcp", "bin", "tereno-mcp.mjs");

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (options?.wallet) env.TERENO_WALLET = options.wallet;
    if (options?.apiKey) env.TERENO_API_KEY = options.apiKey;
    if (options?.baseUrl) env.TERENO_BASE_URL = options.baseUrl;

    this.child = spawn(process.execPath, [binPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });

    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      const lines = this.buffer.split("\n");
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line) as JsonRpcResponse;
        if (typeof parsed.id === "number" && this.pending.has(parsed.id)) {
          const resolve = this.pending.get(parsed.id)!;
          this.pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    });
  }

  async rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<JsonRpcResponse<T>> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve as (msg: JsonRpcResponse) => void);
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async initialize(): Promise<void> {
    await this.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "tereno-mcp-e2e-harness", version: "0.1.0" },
    });
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const res = await this.rpc<{ tools: McpToolDefinition[] }>("tools/list", {});
    return res.result?.tools ?? [];
  }

  async callTool<T = unknown>(name: string, args: Record<string, unknown>): Promise<{ raw: JsonRpcResponse; data: T }> {
    const raw = await this.rpc<{ content?: Array<{ type: string; text?: string }>; isError?: boolean }>("tools/call", {
      name,
      arguments: args,
    });
    const text = raw.result?.content?.[0]?.text ?? "";
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Keep raw text when tool returns human-readable paywall or validation string
    }
    return { raw, data: data as T };
  }

  close(): void {
    this.child.kill();
  }
}
