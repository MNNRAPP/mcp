// Runtime wait() inlined into @browsermcp/mcp@0.1.3 from packages/utils/src/index.ts.
export async function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(), ms);
  });
}
