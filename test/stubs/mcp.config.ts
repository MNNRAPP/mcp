const port = Number(process.env.BRIDGE_WS_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error("BRIDGE_WS_PORT must be a positive integer");
}

export const mcpConfig = {
  defaultWsPort: port,
  errors: {
    noConnectedTab: "No tab is connected",
  },
};
