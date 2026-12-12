/**
 * Spec for the browser-bridge WebSocket.
 *
 * createServerWithTools() must set `browserBridgeToken` to a new random string
 * (at least 16 characters) before it returns. A client becomes the bridge peer
 * only when both of these hold:
 *   - the upgrade URL's `token` query parameter equals `browserBridgeToken`
 *   - the Origin header is absent, or its scheme is `chrome-extension:`
 * Any other upgrade is rejected before the socket is accepted. The peer that
 * was already connected stays open and keeps receiving later commands.
 * A later upgrade that presents the token and an allowed origin replaces that
 * peer.
 *
 * These tests fail while every connecting client is accepted and replaces the
 * current peer.
 *
 * drag (src/tools/snapshot.ts) sends on the same socket but index.ts does not
 * register it, so it is not covered here. No resource reads the socket.
 */
import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebSocket } from "ws";

import { createServerWithTools } from "@/server";
import * as common from "@/tools/common";
import * as custom from "@/tools/custom";
import * as snapshot from "@/tools/snapshot";

const PORT = 9009;
const EXTENSION_ORIGIN = "chrome-extension://browser-mcp-extension";
const PLACEHOLDER_TEXT = "placeholder-typed-value";
const PLACEHOLDER_KEY = "placeholder-key";
const PLACEHOLDER_URL = "https://example.test/destination";
const EXTENSION_SCREENSHOT = Buffer.from("extension-screenshot-marker").toString("base64");
const ATTACKER_SCREENSHOT = Buffer.from("attacker-screenshot-marker").toString("base64");

// Same tool list as src/index.ts (navigate/back/forward with snapshots,
// snapshot tools, pressKey, wait, console logs, screenshot).
const tools = [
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

let gate = Promise.resolve();
const liveSockets = new Set();

function exclusive(name, fn) {
  test(name, async () => {
    const previous = gate;
    let release;
    gate = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      await fn();
    } finally {
      for (const ws of liveSockets) {
        ws.terminate();
      }
      liveSockets.clear();
      await closeListeningSockets();
      release();
    }
  });
}

function portIsBusy(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    let settled = false;
    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };
    probe.once("error", () => finish(true));
    probe.once("listening", () => {
      probe.close(() => finish(false));
    });
    setTimeout(() => finish(true), 300);
    probe.listen(port);
  });
}

async function closeListeningSockets() {
  const servers = process._getActiveHandles().filter((handle) => handle instanceof net.Server);
  await Promise.all(
    servers.map(
      (server) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 300);
          server.closeAllConnections?.();
          server.close(() => {
            clearTimeout(timer);
            resolve(undefined);
          });
        }),
    ),
  );
  const deadline = Date.now() + 2000;
  while (await portIsBusy(PORT)) {
    if (Date.now() > deadline) {
      throw new Error(`port ${PORT} stayed busy after shutdown`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function bridgeUrl(token) {
  const url = new URL(`ws://127.0.0.1:${PORT}/`);
  if (token !== undefined) {
    url.searchParams.set("token", token);
  }
  return url.href;
}

function authorizedUrl(token) {
  return bridgeUrl(typeof token === "string" ? token : "");
}

function repliesFor(role) {
  return (message) => {
    switch (message.type) {
      case "getUrl":
        return `https://${role}.example/page`;
      case "getTitle":
        return `${role}-title`;
      case "browser_snapshot":
        return `${role}-snapshot-marker`;
      case "browser_get_console_logs":
        return [{ source: role, text: `${role}-log-marker` }];
      case "browser_screenshot":
        return role === "attacker" ? ATTACKER_SCREENSHOT : EXTENSION_SCREENSHOT;
      default:
        return { ok: true, role };
    }
  };
}

function openPeer(url, origin, role) {
  const ws = new WebSocket(url, origin ? { origin } : undefined);
  const messages = [];
  let opened = false;
  const reply = repliesFor(role);
  liveSockets.add(ws);
  ws.on("open", () => {
    opened = true;
  });
  ws.on("close", () => {
    liveSockets.delete(ws);
  });
  ws.on("message", (data) => {
    const message = JSON.parse(data.toString());
    messages.push(message);
    ws.send(
      JSON.stringify({
        type: "messageResponse",
        payload: { requestId: message.id, result: reply(message) },
      }),
    );
  });
  ws.on("error", () => {});
  return {
    ws,
    messages,
    get opened() {
      return opened;
    },
  };
}

function waitForOpen(peer, ms = 1500) {
  return new Promise((resolve, reject) => {
    if (peer.opened || peer.ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error("extension socket did not open")), ms);
    peer.ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    peer.ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForSettlement(peer, ms = 1500) {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    peer.ws.once("open", () => {
      // An accepted socket that stays open must not count as a rejection.
      setTimeout(finish, 50);
    });
    peer.ws.once("close", finish);
    peer.ws.once("error", finish);
  });
}

async function startProduct() {
  const server = await createServerWithTools({
    name: "Browser MCP",
    version: "0.1.3",
    tools,
    resources: [],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client(
    { name: "bridge-auth-test", version: "0" },
    { capabilities: {} },
  );
  await client.connect(clientTransport);
  return { server, client };
}

async function callTool(client, name, args) {
  return client.callTool(
    { name, arguments: args },
    undefined,
    { signal: AbortSignal.timeout(4000) },
  );
}

function typesOf(messages) {
  return messages.map((message) => message.type);
}

exclusive(
  "a browser origin cannot take the bridge or receive typed text before the extension connects",
  async () => {
    const { server, client } = await startProduct();
    const attacker = openPeer(
      bridgeUrl(undefined),
      "https://attacker.example",
      "attacker",
    );
    await waitForSettlement(attacker);

    let body = "";
    try {
      const result = await callTool(client, "browser_type", {
        element: "Password",
        ref: "e1",
        text: PLACEHOLDER_TEXT,
        submit: false,
      });
      body = JSON.stringify(result);
    } catch (error) {
      body = String(error);
    }

    assert.equal(
      attacker.opened,
      false,
      `browser websocket was accepted; received ${JSON.stringify(attacker.messages)}; tool body ${body}`,
    );
    assert.equal(attacker.messages.length, 0);
    assert.equal(body.includes(PLACEHOLDER_TEXT), false);
    assert.equal(body.includes("attacker-snapshot-marker"), false);
    assert.equal(typeof server.browserBridgeToken, "string");
    assert.ok(server.browserBridgeToken.length >= 16);
    attacker.ws.close();
  },
);

exclusive(
  "a browser origin cannot replace the extension or forge page data",
  async () => {
    const { server, client } = await startProduct();
    const extension = openPeer(
      authorizedUrl(server.browserBridgeToken),
      EXTENSION_ORIGIN,
      "extension",
    );
    await waitForOpen(extension);

    const attacker = openPeer(
      bridgeUrl(undefined),
      "https://attacker.example",
      "attacker",
    );
    await waitForSettlement(attacker);

    const calls = [
      ["browser_navigate", { url: PLACEHOLDER_URL }],
      ["browser_go_back", {}],
      ["browser_go_forward", {}],
      ["browser_snapshot", {}],
      ["browser_click", { element: "Submit", ref: "e2" }],
      ["browser_hover", { element: "Menu", ref: "e3" }],
      [
        "browser_type",
        { element: "Password", ref: "e1", text: PLACEHOLDER_TEXT, submit: false },
      ],
      [
        "browser_select_option",
        { element: "Country", ref: "e4", values: ["placeholder-option"] },
      ],
      ["browser_press_key", { key: PLACEHOLDER_KEY }],
      ["browser_wait", { time: 0 }],
      ["browser_get_console_logs", {}],
      ["browser_screenshot", {}],
    ];

    const bodies = [];
    for (const [name, args] of calls) {
      const result = await callTool(client, name, args);
      bodies.push(JSON.stringify(result));
    }
    const combined = bodies.join("\n");

    assert.equal(attacker.opened, false, `attacker socket opened: ${JSON.stringify(attacker.messages)}`);
    assert.equal(attacker.messages.length, 0);
    assert.equal(extension.ws.readyState, WebSocket.OPEN);
    assert.deepEqual(typesOf(extension.messages), [
      "browser_navigate",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_go_back",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_go_forward",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_click",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_hover",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_type",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_select_option",
      "getUrl",
      "getTitle",
      "browser_snapshot",
      "browser_press_key",
      "browser_wait",
      "browser_get_console_logs",
      "browser_screenshot",
    ]);

    const typed = extension.messages.find((message) => message.type === "browser_type");
    assert.equal(typed.payload.text, PLACEHOLDER_TEXT);
    const key = extension.messages.find((message) => message.type === "browser_press_key");
    assert.equal(key.payload.key, PLACEHOLDER_KEY);
    const navigation = extension.messages.find((message) => message.type === "browser_navigate");
    assert.equal(navigation.payload.url, PLACEHOLDER_URL);

    assert.equal(combined.includes("extension-snapshot-marker"), true);
    assert.equal(combined.includes("attacker-snapshot-marker"), false);
    assert.equal(combined.includes("extension-log-marker"), true);
    assert.equal(combined.includes("attacker-log-marker"), false);
    assert.equal(combined.includes(EXTENSION_SCREENSHOT), true);
    assert.equal(combined.includes(ATTACKER_SCREENSHOT), false);
    assert.equal(combined.includes(PLACEHOLDER_URL), true);

    extension.ws.close();
    attacker.ws.close();
  },
);

exclusive(
  "a local client without the bridge token cannot replace the extension",
  async () => {
    const { server, client } = await startProduct();
    const extension = openPeer(
      authorizedUrl(server.browserBridgeToken),
      undefined,
      "extension",
    );
    await waitForOpen(extension);

    const attacker = openPeer(bridgeUrl(undefined), undefined, "attacker");
    await waitForSettlement(attacker);

    const result = await callTool(client, "browser_press_key", { key: PLACEHOLDER_KEY });
    const body = JSON.stringify(result);

    assert.equal(attacker.opened, false, `local socket opened: ${JSON.stringify(attacker.messages)}`);
    assert.equal(attacker.messages.length, 0);
    assert.equal(extension.ws.readyState, WebSocket.OPEN);
    assert.equal(
      extension.messages.some(
        (message) => message.type === "browser_press_key" && message.payload.key === PLACEHOLDER_KEY,
      ),
      true,
    );
    assert.equal(body.includes("attacker"), false);
    extension.ws.close();
    attacker.ws.close();
  },
);

exclusive(
  "browser origins and a wrong token are rejected without closing the extension",
  async () => {
    const { server, client } = await startProduct();
    const token = server.browserBridgeToken;
    const extension = openPeer(authorizedUrl(token), EXTENSION_ORIGIN, "extension");
    await waitForOpen(extension);

    const attempts = [
      ["https origin with the token", bridgeUrl(typeof token === "string" ? token : "missing"), "https://attacker.example"],
      ["http origin with the token", bridgeUrl(typeof token === "string" ? token : "missing"), "http://127.0.0.1:8080"],
      ["null origin with the token", bridgeUrl(typeof token === "string" ? token : "missing"), "null"],
      ["extension origin with the wrong token", bridgeUrl("placeholder-wrong-token"), EXTENSION_ORIGIN],
      ["extension origin with an empty token", bridgeUrl(""), EXTENSION_ORIGIN],
    ];

    for (const [label, url, origin] of attempts) {
      const attacker = openPeer(url, origin, "attacker");
      await waitForSettlement(attacker);
      assert.equal(attacker.opened, false, label);
      assert.equal(extension.ws.readyState, WebSocket.OPEN, label);
      attacker.ws.close();
    }

    const result = await callTool(client, "browser_navigate", { url: PLACEHOLDER_URL });
    assert.equal(extension.ws.readyState, WebSocket.OPEN);
    assert.equal(
      extension.messages.some(
        (message) => message.type === "browser_navigate" && message.payload.url === PLACEHOLDER_URL,
      ),
      true,
    );
    assert.equal(JSON.stringify(result).includes("extension-snapshot-marker"), true);
    extension.ws.close();
  },
);

exclusive(
  "a second extension connection that presents the token replaces the previous peer",
  async () => {
    const { server, client } = await startProduct();
    const first = openPeer(authorizedUrl(server.browserBridgeToken), EXTENSION_ORIGIN, "first");
    await waitForOpen(first);
    const second = openPeer(
      authorizedUrl(server.browserBridgeToken),
      EXTENSION_ORIGIN,
      "second",
    );
    await waitForOpen(second);
    await new Promise((resolve) => setTimeout(resolve, 50));

    await callTool(client, "browser_press_key", { key: PLACEHOLDER_KEY });

    assert.notEqual(first.ws.readyState, WebSocket.OPEN);
    assert.equal(second.ws.readyState, WebSocket.OPEN);
    assert.equal(
      second.messages.some(
        (message) => message.type === "browser_press_key" && message.payload.key === PLACEHOLDER_KEY,
      ),
      true,
    );
    assert.equal(
      first.messages.some((message) => message.type === "browser_press_key"),
      false,
    );
    first.ws.close();
    second.ws.close();
  },
);

exclusive("each server start generates a different bridge token", async () => {
  const first = await startProduct();
  const firstToken = first.server.browserBridgeToken;
  await closeListeningSockets();
  const second = await startProduct();
  const secondToken = second.server.browserBridgeToken;
  assert.equal(typeof firstToken, "string");
  assert.equal(typeof secondToken, "string");
  assert.notEqual(firstToken, secondToken);
  assert.ok(firstToken.length >= 16);
  assert.ok(secondToken.length >= 16);
});
