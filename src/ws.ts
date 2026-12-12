import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { WebSocketServer } from "ws";

import { mcpConfig } from "@repo/config/mcp.config";
import { wait } from "@repo/utils";

import { isPortInUse, killProcessOnPort } from "@/utils/port";

const ALLOWED_ORIGIN_PROTOCOL = "chrome-extension:";

export function generateBridgeToken(): string {
  return randomBytes(32).toString("base64url");
}

function hasAllowedOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  // Non-browser clients send no Origin header; they still need the token.
  if (origin === undefined) {
    return true;
  }
  try {
    return new URL(origin).protocol === ALLOWED_ORIGIN_PROTOCOL;
  } catch {
    return false;
  }
}

function hasValidToken(request: IncomingMessage, expected: string): boolean {
  let presented: string[];
  try {
    presented = new URL(request.url ?? "/", "ws://localhost").searchParams.getAll(
      "token",
    );
  } catch {
    return false;
  }
  if (presented.length !== 1) {
    return false;
  }
  const actualBuffer = Buffer.from(presented[0]);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

export function isAuthorizedBridgeClient(
  request: IncomingMessage,
  token: string,
): boolean {
  return hasAllowedOrigin(request) && hasValidToken(request, token);
}

export async function createWebSocketServer(
  token: string,
  port: number = mcpConfig.defaultWsPort,
): Promise<WebSocketServer> {
  if (!token) {
    throw new Error("A browser bridge token is required");
  }
  killProcessOnPort(port);
  // Wait until the port is free
  while (await isPortInUse(port)) {
    await wait(100);
  }
  return new WebSocketServer({
    port,
    verifyClient: ({ req }, callback) => {
      if (isAuthorizedBridgeClient(req, token)) {
        callback(true);
      } else {
        callback(false, 401, "Unauthorized");
      }
    },
  });
}
