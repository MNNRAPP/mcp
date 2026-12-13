const testPackage = new URL("./package.json", import.meta.url);

const stubSpecifiers = new Map([
  ["@repo/config/mcp.config", "./stubs/mcp.config.ts"],
  ["@repo/utils", "./stubs/utils.ts"],
  ["@r2r/messaging/ws/sender", "./stubs/sender.ts"],
  ["@repo/messaging/types", "./stubs/types.ts"],
  ["@repo/types/messages/ws", "./stubs/types.ts"],
]);

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    return {
      url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href,
      shortCircuit: true,
    };
  }

  const stub = stubSpecifiers.get(specifier);
  if (stub) {
    return {
      url: new URL(stub, import.meta.url).href,
      shortCircuit: true,
    };
  }

  if (
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !specifier.startsWith("node:") &&
    !specifier.includes("://")
  ) {
    return nextResolve(specifier, {
      ...context,
      parentURL: testPackage.href,
    });
  }

  return nextResolve(specifier, context);
}
