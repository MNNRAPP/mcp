export function createSocketMessageSender(_ws: unknown) {
  return {
    sendSocketMessage(): Promise<never> {
      throw new Error("socket messages are not part of this test");
    },
  };
}
