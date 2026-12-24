import { ProviderError } from "./types";

export interface Connection {
  baseUrl: string;
  apiKey?: string;
  /** Send through the local relay (default) or straight from the browser */
  relay: boolean;
}

export function request(conn: Connection, url: string, init: { body?: unknown; signal: AbortSignal }): Promise<Response> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;
  if (conn.relay) headers["x-weft-target"] = url;
  return fetch(conn.relay ? "/relay" : url, {
    method: init.body !== undefined ? "POST" : "GET",
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  }).catch((e) => {
    if (init.signal.aborted) throw e;
    throw new ProviderError(`Could not reach ${conn.relay ? "the Weft relay" : url}. ${conn.relay ? "Is the dev server or relay still running?" : "The server may be down or may block browser requests (CORS)."}`);
  });
}

export async function errorText(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    const j = JSON.parse(body);
    const m = j?.error?.message ?? j?.error ?? j?.message ?? j?.detail;
    if (typeof m === "string") return m;
  } catch {
    // not JSON
  }
  return body.slice(0, 300) || res.statusText;
}

export async function json(conn: Connection, url: string, init: { body?: unknown; signal: AbortSignal }): Promise<any> {
  const res = await request(conn, url, init);
  if (!res.ok) throw new ProviderError(`${new URL(url).pathname} returned ${res.status}: ${await errorText(res)}`);
  return res.json();
}

/** Server-sent events to parsed JSON payloads. Cancels the connection when the consumer stops early. */
export async function* sse(res: Response): AsyncGenerator<any> {
  if (!res.body) throw new ProviderError("The server sent an empty response");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return;
        if (!data) continue;
        let payload: any;
        try {
          payload = JSON.parse(data);
        } catch {
          throw new ProviderError(`The server sent a malformed event: ${data.slice(0, 120)}`);
        }
        if (payload.error) throw new ProviderError(typeof payload.error === "string" ? payload.error : (payload.error.message ?? "The server reported an error mid-stream"));
        yield payload;
      }
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
