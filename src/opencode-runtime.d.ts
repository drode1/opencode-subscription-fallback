// OpenCode provides these modules at plugin load time.
declare module "@opencode/plugin/rpc" {
  export const Rpc: { define(contract: unknown): unknown };
}

declare module "@opencode/plugin/tui" {
  export const Plugin: { define<T>(plugin: T): T };
}
