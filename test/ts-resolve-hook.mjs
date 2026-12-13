import path from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(new URL(".", import.meta.url).pathname, "..");

const stubs = {
  "@repo/config/mcp.config": "./stubs/mcp.config.ts",
  "@repo/utils": "./stubs/utils.ts",
  "@r2r/messaging/ws/sender": "./stubs/messaging-sender.ts",
  "@repo/messaging/types": "./stubs/messaging-types.ts",
  "@repo/types/messages/ws": "./stubs/socket-message-map.ts",
};

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const relative = specifier.slice(2);
    const file = path.join(repoRoot, "src", `${relative}.ts`);
    return nextResolve(pathToFileURL(file).href, context);
  }

  const stub = stubs[specifier];
  if (stub) {
    return nextResolve(new URL(stub, import.meta.url).href, context);
  }

  return nextResolve(specifier, context);
}
