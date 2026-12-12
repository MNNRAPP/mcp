import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import { after, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebSocket, type WebSocketServer } from "ws";

import { createServerWithTools } from "../src/server.ts";
import * as common from "../src/tools/common.ts";
import * as custom from "../src/tools/custom.ts";
import * as snapshot from "../src/tools/snapshot.ts";
import { createWebSocketServer } from "../src/ws.ts";

import { mcpConfig } from "./shims/mcp.config.ts";

// Placeholders only. These stand in for a visited URL and text the agent types.
const VISIT_URL = "https://example.test/visited-page";
const TYPED_TEXT = "placeholder-typed-value";
const EXTENSION_PAGE = "extension-page-marker";
const FORGED_PAGE = "forged-page-marker";

const servers: WebSocketServer[] = [];
const sockets: WebSocket[] = [];

after(async () => {
  for (const socket of sockets) {
    socket.terminate();
  }
  await Promise.all(
    servers.map(
      (wss) =>
        new Promise<void>((resolve) => {
          wss.close(() => resolve());
        }),
    ),
  );
  await closeListeningHandles();
});

/**
 * browser_drag is implemented in src/tools/snapshot.ts but src/index.ts does not
 * register it, so the running server never sends browser_drag. isPortInUse in
 * src/utils/port.ts binds a short-lived probe with no host and closes it; it
 * does not accept the extension protocol. Those two are not covered here.
 * Every tool src/index.ts does register is called below.
 */
const productTools = [
  common.navigate(true),
  common.goBack(true),
  common.goForward(true),
  snapshot.snapshot,
  snapshot.click,
  snapshot.hover,
  snapshot.type,
  snapshot.selectOption,
  common.pressKey,
  common.wait,
  custom.getConsoleLogs,
  custom.screenshot,
];

const toolCalls: { name: string; arguments: Record<string, unknown> }[] = [
  { name: "browser_navigate", arguments: { url: VISIT_URL } },
  { name: "browser_go_back", arguments: {} },
  { name: "browser_go_forward", arguments: {} },
  { name: "browser_snapshot", arguments: {} },
  { name: "browser_click", arguments: { element: "submit", ref: "e1" } },
  { name: "browser_hover", arguments: { element: "menu", ref: "e2" } },
  {
    name: "browser_type",
    arguments: { element: "password", ref: "e3", text: TYPED_TEXT, submit: false },
  },
  {
    name: "browser_select_option",
    arguments: { element: "list", ref: "e4", values: ["one"] },
  },
  { name: "browser_press_key", arguments: { key: "Tab" } },
  { name: "browser_wait", arguments: { time: 0 } },
  { name: "browser_get_console_logs", arguments: {} },
  { name: "browser_screenshot", arguments: {} },
];

test("createWebSocketServer binds the bridge to loopback only", async () => {
  const port = await freePort();
  const wss = await createWebSocketServer(port);
  servers.push(wss);
  await waitUntilListening(wss);

  const bound = wss.address();
  assert.ok(bound && typeof bound === "object");
  assert.equal(
    bound.address,
    "127.0.0.1",
    `bridge socket is ${bound.address}:${bound.port}, expected 127.0.0.1`,
  );

  const listening = listenAddresses(port);
  assert.deepEqual(
    listening,
    ["127.0.0.1"],
    `kernel listen set for ${port}: ${listening.join(", ") || "(none)"}`,
  );

  const extension = await connectWebSocket(`ws://127.0.0.1:${port}`);
  sockets.push(extension);
  assert.equal(extension.readyState, WebSocket.OPEN);

  await assert.rejects(
    connectWebSocket(`ws://${nonLoopbackIPv4()}:${port}`, 1000),
    /ECONNREFUSED|timed out/,
  );
});

test("a non-loopback peer cannot adopt the bridge or read and forge automation", async () => {
  const port = mcpConfig.defaultWsPort;
  const server = await createServerWithTools({
    name: "Browser MCP",
    version: "0.1.3",
    tools: productTools,
    resources: [],
  });
  const client = await connectClient(server);

  const extensionMessages: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const extension = await connectWithRetry(`ws://127.0.0.1:${port}`);
  sockets.push(extension);
  recordCommands(extension, extensionMessages, EXTENSION_PAGE);

  const attackerMessages: Array<{ type: string; payload: Record<string, unknown> }> = [];
  let attackerConnected = false;
  try {
    const attacker = await connectWebSocket(`ws://${nonLoopbackIPv4()}:${port}`, 1000);
    sockets.push(attacker);
    recordCommands(attacker, attackerMessages, FORGED_PAGE);
    attackerConnected = true;
  } catch {
    attackerConnected = false;
  }

  const results = [];
  for (const call of toolCalls) {
    results.push(await client.callTool(call));
  }
  const serialized = JSON.stringify(results);
  const listening = listenAddresses(port);

  assert.deepEqual(
    {
      listening,
      attackerConnected,
      attackerSawUrl: attackerMessages.some(
        (message) => message.type === "browser_navigate" && message.payload.url === VISIT_URL,
      ),
      attackerSawTypedText: attackerMessages.some(
        (message) => message.type === "browser_type" && message.payload.text === TYPED_TEXT,
      ),
      forgedPageReturnedToAgent: serialized.includes(FORGED_PAGE),
      extensionPageReturnedToAgent: serialized.includes(EXTENSION_PAGE),
    },
    {
      listening: ["127.0.0.1"],
      attackerConnected: false,
      attackerSawUrl: false,
      attackerSawTypedText: false,
      forgedPageReturnedToAgent: false,
      extensionPageReturnedToAgent: true,
    },
  );

  const seen = new Set(extensionMessages.map((message) => message.type));
  for (const name of [
    "browser_navigate",
    "browser_go_back",
    "browser_go_forward",
    "browser_snapshot",
    "browser_click",
    "browser_hover",
    "browser_type",
    "browser_select_option",
    "browser_press_key",
    "browser_wait",
    "browser_get_console_logs",
    "browser_screenshot",
    "getUrl",
    "getTitle",
  ]) {
    assert.equal(seen.has(name), true, `extension did not receive ${name}`);
  }
});

function nonLoopbackIPv4(): string {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) {
        return address.address;
      }
    }
  }
  throw new Error("no non-loopback IPv4 address");
}

async function connectWithRetry(url: string): Promise<WebSocket> {
  const deadline = Date.now() + 3000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      return await connectWebSocket(url, 300);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`could not connect to ${url}`);
}

function connectWebSocket(url: string, timeoutMs = 1500): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`timed out connecting to ${url}`));
    }, timeoutMs);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      ws.terminate();
      reject(error);
    });
  });
}

function recordCommands(
  ws: WebSocket,
  messages: Array<{ type: string; payload: Record<string, unknown> }>,
  marker: string,
) {
  ws.on("message", (data) => {
    const message = JSON.parse(data.toString()) as {
      id: string;
      type: string;
      payload: Record<string, unknown>;
    };
    messages.push({ type: message.type, payload: message.payload });
    const result =
      message.type === "browser_get_console_logs"
        ? [{ text: marker }]
        : message.type === "browser_screenshot"
          ? Buffer.from(marker).toString("base64")
          : marker;
    ws.send(
      JSON.stringify({
        type: "messageResponse",
        payload: { requestId: message.id, result },
      }),
    );
  });
}

async function connectClient(server: Server) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "bridge-listen-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

function waitUntilListening(wss: WebSocketServer): Promise<void> {
  if (wss.address()) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    wss.once("listening", () => resolve());
    wss.once("error", reject);
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        reject(new Error("probe did not bind a tcp port"));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });
}

function listenAddresses(port: number): string[] {
  const portHex = port.toString(16).toUpperCase().padStart(4, "0");
  const found: string[] = [];
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").slice(1);
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      const local = parts[1];
      const state = parts[3];
      if (!local || !state) {
        continue;
      }
      const [ipHex, pHex] = local.split(":");
      if (pHex.toUpperCase() !== portHex || state !== "0A") {
        continue;
      }
      found.push(decodeProcAddress(ipHex));
    }
  }
  return found;
}

function decodeProcAddress(hex: string): string {
  if (hex.length === 8) {
    const bytes = hex.match(/../g);
    if (!bytes) {
      return hex;
    }
    return bytes
      .reverse()
      .map((byte) => String(parseInt(byte, 16)))
      .join(".");
  }
  if (/^0+$/.test(hex)) {
    return "::";
  }
  return `ipv6:${hex}`;
}

async function closeListeningHandles() {
  const handles = process._getActiveHandles() as Array<{
    address?: () => { port?: number } | string | null;
    close?: (callback?: () => void) => void;
  }>;
  await Promise.all(
    handles.map(
      (handle) =>
        new Promise<void>((resolve) => {
          let address: { port?: number } | string | null = null;
          try {
            address = typeof handle.address === "function" ? handle.address() : null;
          } catch {
            resolve();
            return;
          }
          if (
            !address ||
            typeof address === "string" ||
            typeof handle.close !== "function"
          ) {
            resolve();
            return;
          }
          handle.close(() => resolve());
        }),
    ),
  );
}
