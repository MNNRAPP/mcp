// wait() bundled in @browsermcp/mcp@0.1.3 dist/index.js (packages/utils/src/index.ts).
export async function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(), ms);
  });
}
