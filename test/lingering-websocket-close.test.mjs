import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PORT = 9009;
// Above the idle bridge (about 30 descriptors) and below the burst, so a
// process that keeps every peer that ignores close runs out of descriptors.
const NOFILE = 64;
const BURST = 48;
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

test(
  "peers that ignore the closing handshake cannot exhaust the browser bridge",
  { timeout: 20_000 },
  async () => {
    const child = spawn(
      "bash",
      [
        "-c",
        `ulimit -n ${NOFILE} && exec "${process.execPath}" --experimental-strip-types --import ./test/register.mjs ./test/bridge-server.ts`,
      ],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });

    const sockets = [];
    try {
      await waitForReady(child);
      assert.equal(child.exitCode, null, output);

      let refusedAt = null;
      let refusedError = "";
      for (let i = 0; i < BURST; i++) {
        try {
          sockets.push(await openHandshakeIgnoringClose(PORT));
        } catch (error) {
          refusedAt = i;
          refusedError = error instanceof Error ? error.message : String(error);
          break;
        }
      }

      await delay(200);
      const held =
        child.exitCode === null ? countHeldBridgeSockets(child.pid, PORT) : -1;

      assert.equal(
        refusedAt,
        null,
        `bridge stopped accepting connection ${refusedAt} of ${BURST} ` +
          `(process file-descriptor limit ${NOFILE}, sockets still held ${held}): ${refusedError}`,
      );
      assert.ok(
        held <= 1,
        `bridge still holds ${held} sockets after ${BURST} peers ignored the closing handshake`,
      );

      sockets.push(await openHandshakeIgnoringClose(PORT));
    } finally {
      for (const socket of sockets) socket.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
      await new Promise((resolve) => child.once("exit", resolve));
    }
  },
);

function waitForReady(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("bridge did not listen on the default WebSocket port"));
    }, 8000);
    child.stdout.on("data", function onData(chunk) {
      if (!chunk.toString().includes("listening")) return;
      clearTimeout(timer);
      child.stdout.off("data", onData);
      resolve();
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`bridge exited before listening (${code ?? signal})`));
    });
  });
}

function openHandshakeIgnoringClose(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const key = crypto.randomBytes(16).toString("base64");
    let buffered = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("timed out waiting for the WebSocket handshake"));
    }, 1000);

    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once("connect", () => {
      socket.write(
        `GET / HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Upgrade: websocket\r\n` +
          `Connection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\n` +
          `Sec-WebSocket-Version: 13\r\n` +
          `\r\n`,
      );
    });
    socket.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const headerEnd = buffered.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = buffered.subarray(0, headerEnd).toString("latin1");
      clearTimeout(timer);
      socket.removeAllListeners("data");
      if (!header.startsWith("HTTP/1.1 101")) {
        socket.destroy();
        reject(new Error(header.split("\r\n")[0] || "handshake refused"));
        return;
      }
      // Leave the TCP connection open and do not answer a close frame.
      socket.pause();
      resolve(socket);
    });
  });
}

function countHeldBridgeSockets(pid, port) {
  const inodes = new Set();
  const fdDir = `/proc/${pid}/fd`;
  if (!fs.existsSync(fdDir)) return -1;
  for (const fd of fs.readdirSync(fdDir)) {
    let link = "";
    try {
      link = fs.readlinkSync(path.join(fdDir, fd));
    } catch {
      continue;
    }
    const match = /^socket:\[(\d+)\]$/.exec(link);
    if (match) inodes.add(match[1]);
  }

  const portHex = port.toString(16).toUpperCase();
  let held = 0;
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const lines = fs.readFileSync(table, "utf8").trim().split("\n").slice(1);
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      const localPort = parts[1]?.split(":").pop()?.toUpperCase();
      const state = parts[3];
      const inode = parts[9];
      if (localPort !== portHex || !inodes.has(inode)) continue;
      if (state === "0A") continue;
      held += 1;
    }
  }
  return held;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
