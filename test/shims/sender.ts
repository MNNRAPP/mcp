import { WebSocket } from "ws";

// createSocketMessageSender as shipped inside @browsermcp/mcp@0.1.3
// (packages-r2r/messaging/src/ws/sender.ts). The bridge sends automation
// commands through this encoder and trusts messageResponse payloads as results.
const MESSAGE_RESPONSE_TYPE = "messageResponse";

export function createSocketMessageSender<Map>(ws: WebSocket) {
  async function sendSocketMessage(
    type: string,
    payload: unknown,
    options: { timeoutMs?: number } = { timeoutMs: 30000 },
  ) {
    const { timeoutMs } = options;
    const id = generateId();
    const message = { id, type, payload };
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        removeSocketMessageResponseListener();
        ws.removeEventListener("error", errorHandler);
        ws.removeEventListener("close", cleanup);
        clearTimeout(timeoutId);
      };
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs) {
        timeoutId = setTimeout(() => {
          cleanup();
          reject(new Error(`WebSocket response timeout after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      const removeSocketMessageResponseListener = addSocketMessageResponseListener(
        ws,
        (responseMessage) => {
          const { payload: payload2 } = responseMessage;
          if (payload2.requestId !== id) {
            return;
          }
          const { result, error } = payload2;
          if (error) {
            reject(new Error(error));
          } else {
            resolve(result);
          }
          cleanup();
        },
      );
      const errorHandler = () => {
        cleanup();
        reject(new Error("WebSocket error occurred"));
      };
      ws.addEventListener("error", errorHandler);
      ws.addEventListener("close", cleanup);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
      } else {
        cleanup();
        reject(new Error("WebSocket is not open"));
      }
    });
  }
  return { sendSocketMessage };
}

function addSocketMessageResponseListener(
  ws: WebSocket,
  typeListener: (message: {
    payload: { requestId: string; result?: unknown; error?: string };
  }) => Promise<void> | void,
) {
  const listener = async (event: { data: { toString(): string } }) => {
    const message = JSON.parse(event.data.toString());
    if (message.type !== MESSAGE_RESPONSE_TYPE) {
      return;
    }
    await typeListener(message);
  };
  ws.addEventListener("message", listener);
  return () => ws.removeEventListener("message", listener);
}

function generateId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const timestamp = Date.now().toString(36);
  const randomStr = Math.random().toString(36).substring(2, 10);
  return `${timestamp}-${randomStr}`;
}
