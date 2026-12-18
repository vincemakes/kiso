/** The page is in the desktop app's window, which makes room for its traffic lights (apps/desktop/src/window.ts). The app has a version of its own, so a version shown there says that it is the agent's. */
export const inApp = (): boolean => document.documentElement.dataset["lights"] !== undefined;
