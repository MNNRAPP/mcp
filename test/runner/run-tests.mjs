import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const outfile = path.join(here, ".generated-browser-bridge-auth.test.mjs");

const stubs = {
  "@repo/config/mcp.config": path.join(root, "test/stubs/mcp.config.mjs"),
  "@repo/utils": path.join(root, "test/stubs/utils.mjs"),
  "@repo/messaging/types": path.join(root, "test/stubs/messaging-types.mjs"),
  "@repo/types/messages/ws": path.join(root, "test/stubs/socket-message-map.mjs"),
  "@repo/types/mcp/tool": path.join(root, "test/stubs/mcp-tool.mjs"),
  "@r2r/messaging/ws/sender": path.join(root, "test/stubs/sender.mjs"),
};

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["test/browser-bridge-auth.test.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  outfile,
  nodePaths: [path.join(here, "node_modules")],
  plugins: [
    {
      name: "workspace-stubs",
      setup(build) {
        build.onResolve({ filter: /^@\// }, (args) => {
          let rel = args.path.slice(2);
          if (!rel.endsWith(".ts")) {
            rel += ".ts";
          }
          return { path: path.join(root, "src", rel) };
        });
        build.onResolve({ filter: /^@(repo|r2r)\// }, (args) => {
          const stub = stubs[args.path];
          if (!stub) {
            return { errors: [{ text: `No test stub for ${args.path}` }] };
          }
          return { path: stub };
        });
      },
    },
  ],
});

const child = spawn(
  process.execPath,
  ["--test", "--test-concurrency=1", outfile],
  { stdio: "inherit" },
);
const exitCode = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("exit", (code) => resolve(code ?? 1));
});
process.exit(exitCode);
