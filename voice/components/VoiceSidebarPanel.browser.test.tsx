import { page } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarChromeFooter } from "../../components/sidebar/SidebarChrome";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";

// The thread list needs live environments; the call sits in the footer below it.
vi.mock(import("../../components/Sidebar"), () => ({
  default: (() => (
    <>
      <div className="flex-1 p-4 pt-16 text-sm text-muted-foreground">Threads</div>
      <SidebarChromeFooter isElectron={false} />
    </>
  )) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { AppSidebarLayout } from "../../components/AppSidebarLayout";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  clearCall,
  markCallStarted,
  setVoiceController,
  updateSpokenText,
  useVoiceStore,
  type ActiveChat,
} from "../voiceStore";

const OTHER_REF = scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("other"));
const actions = {
  openBoundChat: vi.fn(),
  moveToActiveChat: vi.fn(),
  stop: vi.fn(),
  toggleMute: vi.fn(),
};
const view = (threadId: string) =>
  useVoiceStore.setState({ activeChat: { threadId } as ActiveChat });

function Chats() {
  const composer = "absolute inset-x-3 bottom-3 h-20 rounded-2xl border border-border bg-card p-3";
  return (
    <div className="flex min-w-0 flex-1">
      <main className="relative flex-1">
        <header
          data-testid="header"
          className={`flex h-(--workspace-topbar-height) items-center border-b border-border px-5 ${COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS}`}
        >
          <span data-testid="title">Fix the login redirect</span>
        </header>
        <div className={composer}>Main chat message</div>
      </main>
      <aside className="relative w-96 border-l border-border">
        <div data-testid="side-composer" className={composer}>
          Side chat message
        </div>
      </aside>
    </div>
  );
}

const renderApp = () =>
  render(
    <AppSidebarLayout>
      <Chats />
    </AppSidebarLayout>,
  );

function overlaps(a: Element, b: Element) {
  const x = a.getBoundingClientRect();
  const y = b.getBoundingClientRect();
  return x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
}

describe("a call that belongs to no chat on screen", () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
    localStorage.removeItem("chat_thread_sidebar_open");
    localStorage.removeItem("chat_thread_sidebar_width");
    setVoiceController(actions as never);
    clearCall();
    view("viewed");
    useVoiceStore.setState({
      status: "ready",
      boundChat: {
        threadRef: null,
        threadId: "other",
        title: "Refactor the payment webhooks and retry queue",
        projectTitle: "storefront",
        isDraft: false,
      },
    });
    markCallStarted();
    updateSpokenText(
      0,
      "The webhook refactor is done. It moved the retry logic into its own queue, and all the tests pass. There is one open question about how long failed events should be kept before they are deleted.",
      90,
      false,
    );
  });
  afterEach(() => {
    useVoiceStore.setState({ status: "idle", muted: false, boundChat: null, activeChat: null });
    clearCall();
    setVoiceController(null);
  });

  it.each([256, 208])("shows in a %ipx sidebar and covers no chat", async (width) => {
    localStorage.setItem("chat_thread_sidebar_width", String(width));
    actions.openBoundChat.mockClear();
    actions.moveToActiveChat.mockClear();
    await using screen = await renderApp();
    const call = screen.getByRole("region", { name: "Voice call" });
    await expect.element(call).toBeVisible();
    expect(call.element().getBoundingClientRect().width).toBeLessThan(width);
    expect(overlaps(call.element(), screen.getByRole("main").element())).toBe(false);
    expect(overlaps(call.element(), screen.getByTestId("side-composer").element())).toBe(false);
    const buttons = [...call.element().querySelectorAll("button")];
    for (const button of buttons) {
      for (const other of buttons)
        if (other !== button) expect(overlaps(button, other)).toBe(false);
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
        call.element().getBoundingClientRect().right,
      );
    }
    const caption = call.element().querySelector<HTMLElement>(".overflow-y-auto")!;
    expect(caption.scrollTop).toBeGreaterThan(0);
    expect(caption.scrollTop % (caption.clientHeight / 3)).toBeCloseTo(0);
    await call.getByRole("button", { name: "Go back" }).click();
    expect(actions.openBoundChat).toHaveBeenCalledOnce();
    await call.getByRole("button", { name: "Move here" }).click();
    expect(actions.moveToActiveChat).toHaveBeenCalledOnce();
  });

  it("moves to the title bar when the sidebar is closed, beside the chat title", async () => {
    await using screen = await renderApp();
    await screen.getByRole("button", { name: /Toggle main sidebar/ }).click();
    const button = screen.getByRole("button", { name: /^Voice call/ });
    await expect.element(button).toBeVisible();
    await vi.waitFor(() =>
      expect(screen.getByTestId("title").element().getBoundingClientRect().left).toBeGreaterThan(
        button.element().getBoundingClientRect().right,
      ),
    );
    await button.click();
    // The closed sidebar keeps its own copy mounted out of sight.
    const popup = page.getByRole("dialog", { name: "Voice call" });
    await popup.getByRole("button", { name: "End voice call" }).click();
    expect(actions.stop).toHaveBeenCalledOnce();
  });

  it("leaves the sidebar when voice is on the chat on screen", async () => {
    view("other");
    await using screen = await renderApp();
    expect(screen.getByRole("region", { name: "Voice call" }).elements()).toHaveLength(0);
  });

  it.each([256, 208])("says so while the microphone is off, in a %ipx sidebar", async (width) => {
    localStorage.setItem("chat_thread_sidebar_width", String(width));
    actions.toggleMute.mockClear();
    clearCall();
    useVoiceStore.setState({ muted: true });
    await using screen = await renderApp();
    const call = screen.getByRole("region", { name: "Voice call" });
    await expect.element(call).toBeVisible();
    expect(call.element().textContent).toMatch(/Mic off.*microphone is off/);
    await call.getByRole("button", { name: "Unmute microphone" }).click();
    expect(actions.toggleMute).toHaveBeenCalledOnce();
  });

  it("shows the call when the maximized right panel covers its chat", async () => {
    useVoiceStore.setState({
      activeChat: { threadId: "other", threadRef: OTHER_REF } as ActiveChat,
    });
    await using screen = await renderApp();
    const call = screen.getByRole("region", { name: "Voice call" });
    expect(call.elements()).toHaveLength(0);
    useRightPanelStore.getState().open(OTHER_REF, "diff");
    useRightPanelStore.getState().setMaximized(OTHER_REF, true);
    await expect.element(call.getByRole("button", { name: "End voice call" })).toBeVisible();
    await expect.element(call.getByRole("button", { name: "Go back" })).toBeVisible();
    expect(call.getByRole("button", { name: "Move here" }).elements()).toHaveLength(0);
    useRightPanelStore.getState().close(OTHER_REF);
  });
});
