import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const HANDSHAKE_KEY = "dGhlIHNhbXBsZSBub25jZQ==";
const DEFAULT_MAX_PAYLOAD = 100 * 1024 * 1024;

function maskedFrame(firstByte, payload) {
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) {
    masked[i] ^= mask[i % 4];
  }

  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([firstByte, 0x80 | length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, mask, masked]);
}

function declaredLengthFrame(firstByte, length) {
  const header = Buffer.alloc(14);
  header[0] = firstByte;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  header.set([0x11, 0x22, 0x33, 0x44], 10);
  return header;
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function readAvailable(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const timer = setTimeout(() => {
      cleanup();
      resolve(Buffer.concat(chunks));
    }, timeoutMs);
    const onData = (chunk) => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).includes("\r\n\r\n")) {
        cleanup();
        resolve(Buffer.concat(chunks));
      }
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

async function openWebSocket(port) {
  const socket = net.connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.write(
    "GET / HTTP/1.1\r\n" +
      "Host: 127.0.0.1\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Key: ${HANDSHAKE_KEY}\r\n` +
      "Sec-WebSocket-Version: 13\r\n" +
      "\r\n",
  );
  const response = await readAvailable(socket, 2000);
  return { socket, response: response.toString("latin1") };
}

function startBridge(port) {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--import",
      path.join(repoRoot, "test/register-hooks.mjs"),
      path.join(repoRoot, "test/bridge-child.mjs"),
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, BRIDGE_WS_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, exited, output: () => output };
}

async function waitUntilAccepting(port, child, exited) {
  const deadline = Date.now() + 8000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`bridge exited during startup: ${child.exitCode}`);
    }
    try {
      const { socket, response } = await openWebSocket(port);
      socket.destroy();
      if (response.includes("101")) return;
      lastError = new Error(response.slice(0, 200));
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    void exited;
  }
  throw lastError ?? new Error("bridge did not accept a websocket handshake");
}

async function assertSurvivesBadFrame(frame) {
  const port = await reservePort();
  const bridge = startBridge(port);
  try {
    await waitUntilAccepting(port, bridge.child, bridge.exited);

    const attacker = await openWebSocket(port);
    assert.match(attacker.response, /101/);
    attacker.socket.write(frame);
    attacker.socket.end();

    const outcome = await Promise.race([
      bridge.exited.then((status) => ({ kind: "exited", status })),
      new Promise((resolve) => setTimeout(() => resolve({ kind: "alive" }), 1000)),
    ]);

    assert.equal(
      outcome.kind,
      "alive",
      `bridge process exited after one illegal WebSocket frame\n${bridge.output()}`,
    );

    const again = await openWebSocket(port);
    assert.match(
      again.response,
      /101/,
      `bridge stopped accepting clients after one illegal frame\n${bridge.output()}`,
    );
    again.socket.destroy();

    const stillAlive = await Promise.race([
      bridge.exited.then((status) => status),
      new Promise((resolve) => setTimeout(() => resolve(null), 300)),
    ]);
    assert.equal(
      stillAlive,
      null,
      `bridge process exited after the follow-up client connected\n${bridge.output()}`,
    );
  } finally {
    if (bridge.child.exitCode === null && bridge.child.signalCode === null) {
      bridge.child.kill("SIGKILL");
      await bridge.exited;
    }
  }
}

test("a valid text frame does not stop the bridge", async () => {
  await assertSurvivesBadFrame(
    maskedFrame(0x81, Buffer.from("hello", "utf8")),
  );
});

test("an invalid UTF-8 text frame does not stop the bridge", async () => {
  await assertSurvivesBadFrame(maskedFrame(0x81, Buffer.from([0xff])));
});

test("a frame with a reserved bit set does not stop the bridge", async () => {
  await assertSurvivesBadFrame(maskedFrame(0xc1, Buffer.from([0x41])));
});

test("a frame above the maximum payload does not stop the bridge", async () => {
  await assertSurvivesBadFrame(
    declaredLengthFrame(0x81, DEFAULT_MAX_PAYLOAD + 1),
  );
});
