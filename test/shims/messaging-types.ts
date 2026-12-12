export type MessageType<Map> = keyof Map & string;
export type MessagePayload<Map, T extends keyof Map> = Map[T];
