import { createServerWithTools } from "../src/server.ts";

const server = await createServerWithTools({
  name: "browsermcp-test",
  version: "0.0.0",
  tools: [],
  resources: [],
});

process.stdout.write("ready\n");

setInterval(() => {
  void server;
}, 60_000);
