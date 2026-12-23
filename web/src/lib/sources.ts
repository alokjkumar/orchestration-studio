/**
 * Connects the interface to the workspace file API (served by `orchestration-studio
 * open`, or by the Vite dev server in the framework repo) and publishes every accepted
 * snapshot to the workspace store. The interface never reads files any other way.
 *
 * EventSource reconnects by itself after an error; the server sends the current
 * snapshot first on every connection, so a reconnect always reconciles against the
 * latest state of the workspace.
 */
import { workspaceStore } from "./store";
import { applyDisconnect, applySnapshot, parseMessage } from "./workspaceSource";

const events = new EventSource("/api/events");
events.addEventListener("snapshot", (event) => {
  const message = parseMessage((event as MessageEvent<string>).data);
  if (message) workspaceStore.set(applySnapshot(workspaceStore.get(), message));
});
events.addEventListener("error", () => workspaceStore.set(applyDisconnect(workspaceStore.get())));

if (import.meta.hot) {
  // A hot update of this module would open a second stream: close the old one first.
  import.meta.hot.dispose(() => events.close());
  import.meta.hot.accept();
}
