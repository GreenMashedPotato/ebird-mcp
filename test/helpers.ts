import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface CapturedRequest {
  method: string;
  path: string;
  url: URL;
  headers: IncomingHttpHeaders;
  receivedAt: number;
}

export type MockHandler = (request: CapturedRequest, response: ServerResponse) => void | Promise<void>;

export interface MockEbirdServer {
  apiBaseUrl: string;
  requests: CapturedRequest[];
  setHandler(handler: MockHandler): void;
  reset(): void;
  close(): Promise<void>;
}

export function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(body);
}

export async function startMockEbird(): Promise<MockEbirdServer> {
  const requests: CapturedRequest[] = [];
  let handler: MockHandler = (_request, response) => sendJson(response, 200, []);

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const captured: CapturedRequest = {
      method: request.method ?? "",
      path: url.pathname,
      url,
      headers: request.headers,
      receivedAt: performance.now(),
    };
    requests.push(captured);
    void Promise.resolve(handler(captured, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
      if (!response.writableEnded) response.end("mock handler failed");
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;

  return {
    apiBaseUrl: `http://127.0.0.1:${address.port}/v2/`,
    requests,
    setHandler(next: MockHandler) {
      handler = next;
    },
    reset() {
      requests.length = 0;
      handler = (_request, response) => sendJson(response, 200, []);
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
