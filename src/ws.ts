import { WebSocketServer } from "ws";

import { mcpConfig } from "@repo/config/mcp.config";
import { wait } from "@repo/utils";

import { isPortInUse, killProcessOnPort } from "@/utils/port";

// The bridge relays automation commands and page data for the user's browser,
// so it must only be reachable from this machine.
export const WS_HOST = "127.0.0.1";

export async function createWebSocketServer(
  port: number = mcpConfig.defaultWsPort,
): Promise<WebSocketServer> {
  killProcessOnPort(port);
  // Wait until the port is free
  while (await isPortInUse(port, WS_HOST)) {
    await wait(100);
  }
  return new WebSocketServer({ port, host: WS_HOST });
}
