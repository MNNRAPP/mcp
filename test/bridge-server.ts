import net from "node:net";

import { createServerWithTools } from "@/server";

const port = 9009;

await createServerWithTools({
  name: "browsermcp-security-test",
  version: "0.0.0",
  tools: [],
  resources: [],
});

await waitForTcp(port);
process.stdout.write(`listening ${port}\n`);

function waitForTcp(targetPort: number): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ host: "127.0.0.1", port: targetPort });
      socket.once("connect", () => {
        socket.end();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() - started > 5000) {
          reject(new Error(`bridge did not accept TCP on ${targetPort}`));
          return;
        }
        setTimeout(attempt, 20);
      });
    };
    attempt();
  });
}
