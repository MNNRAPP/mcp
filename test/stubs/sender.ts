export function createSocketMessageSender(_ws: unknown) {
  return {
    async sendSocketMessage() {
      throw new Error("socket message sender is not used by this test");
    },
  };
}
