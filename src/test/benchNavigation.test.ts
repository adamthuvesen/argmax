// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

// Execute the same async page script as the WKWebView driver.
const navigate = readFileSync("scripts/bench-latency/navigation.js", "utf8");

it("waits for the selected transcript to be revealed, even when retained rows have layout", async () => {
  const fixture = document.createElement("div");
  fixture.innerHTML = `
    <div class="session-row" data-active="true" data-workspace-id="one">
      <button class="session-link" title="Same — complete — in view"></button>
    </div>
    <div class="session-row" data-workspace-id="two">
      <button class="session-link" title="Same — complete"></button>
    </div>
    <div class="session-multigrid-cell" data-focused="true">
      <div class="conversation-scroll" data-restoring="true">
        <div class="conversation-list"><div class="user-message-group">Retained</div></div>
      </div>
    </div>
    <div class="session-multigrid-cell">
      <div class="conversation-scroll"><div class="conversation-list"><div class="chat-bubble">Other pane</div></div></div>
    </div>`;
  document.body.append(fixture);
  // visibility:hidden keeps a box in WebKit. jsdom has no layout engine.
  for (const el of fixture.querySelectorAll("*")) {
    Object.defineProperty(el, "getClientRects", { value: () => [new DOMRect(0, 0, 80, 20)] });
  }
  const [home, target] = fixture.querySelectorAll<HTMLElement>(".session-row");
  const scroll = fixture.querySelector<HTMLElement>(".conversation-scroll")!;
  const prompt = fixture.querySelector<HTMLElement>(".user-message-group")!;
  target.onclick = () => {
    delete home.dataset.active;
    target.dataset.active = "true";
    scroll.dataset.loading = "true";
    prompt.style.visibility = "hidden";
  };
  const accepted: string[] = [];
  const measure = vi.fn((_name: string, click: () => void, ready: () => boolean) => {
    if (ready()) accepted.push("wrong workspace");
    click();
    for (let frame = 0; frame < 6; frame++) {
      if (ready()) accepted.push(`loading frame ${frame}`);
    }
    delete scroll.dataset.loading;
    if (ready()) accepted.push("still hidden");
    prompt.style.visibility = "visible";
    if (ready()) accepted.push("revealed");
    return { shown: 0, painted: 0, settled: 0, maxFrameGap: 0, ipc: 0 };
  });
  try {
    await runInNewContext(`(async () => { ${navigate} })()`, {
      document,
      getComputedStyle,
      window: { __perf: { measure, key: vi.fn(), sleep: vi.fn() } },
      arg: { only: ["session.switch.first-visit"] },
    });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(accepted).toEqual(["revealed"]);
  } finally {
    fixture.remove();
  }
});
