// Loaded only by the local screenshot driver. Exercise the production launcher
// and dialog with the two cloud calls forwarded to the native Tauri fixture.
import React from "react";
import { createRoot } from "react-dom/client";
import { LaunchSurface } from "../../src/renderer/components/LaunchSurface";
import { demoSnapshot } from "../../src/renderer/demoSnapshot";

export async function drive(endpoint, head, stage, brief, follow, prune) {
  const project = { ...demoSnapshot.projects[0], id: "project-1" };
  const container = document.createElement("main");
  container.className = "app-shell";
  container.dataset.sidebarCollapsed = "true";
  container.style.gridTemplateColumns = "minmax(0, 1fr)";
  document.body.replaceChildren(container);
  const root = createRoot(container);
  const launch = (
    <LaunchSurface
      model={{
        provider: "cursor",
        modelId: "composer-2.5",
        label: "Cursor",
        reasoningEffort: "medium",
      }}
      project={project}
      projects={[project]}
      onLaunchTask={() => {
        throw new Error("Unexpected local launch");
      }}
    />
  );
  root.render(
    <section className="workspace">
      <div className="work-scroll launcher-scroll">{launch}</div>
    </section>,
  );
  async function until(probe, timeout = 20000) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      const found = probe();
      if (found) return found;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    throw new Error("Missing cloud state: " + document.body.innerText.slice(-500));
  }
  const button = (label) =>
    until(() =>
      [...document.querySelectorAll("button:not(:disabled)")].find(
        (el) => el.getAttribute("aria-label") === label || el.innerText.trim() === label,
      ),
    );
  const click = async (label) => (await button(label)).click();
  const see = (label) =>
    until(() => document.querySelector('[role="dialog"]')?.innerText.includes(label));
  await click("Run location: Local");
  const editor = await until(() => document.querySelector('[aria-label="Task prompt"]'));
  editor.focus();
  document.execCommand("insertText", false, brief);
  await button("Review cloud task");
  const invoke = async (input) => {
    const response = await fetch(endpoint, { method: "POST", body: JSON.stringify(input) });
    const body = await response.json();
    if (body.error) throw body.error;
    return body;
  };
  window.argmax = {
    cloud: { prepare: invoke, hosted: invoke },
    system: { confirm: async (message) => message.includes(head) },
  };
  await click("Review cloud task");
  const send = await button("Send task");
  const capture = () => {
    const dialog = document.querySelector(".cloud-task-dialog");
    const rect = dialog.getBoundingClientRect();
    if (
      rect.left < 0 ||
      rect.right > window.innerWidth ||
      rect.bottom > window.innerHeight ||
      [...dialog.querySelectorAll(".cloud-task-dialog-body, .cloud-task-dialog-actions, dd")].some(
        (el) => el.scrollWidth > el.clientWidth + 1,
      )
    )
      throw new Error("Cloud dialog overflow");
    return { stage, width: window.innerWidth };
  };
  if (stage === "preview") return capture();
  send.click();
  send.click();
  await see("Creation uncertain");
  await button("Refresh");
  if (stage === "recovery") return capture();
  await click("Close dialog");
  if (!editor.textContent.includes(brief)) throw new Error("Lost draft");
  const history = await button("Cloud tasks");
  await until(() => history.innerText.includes("Check delivery"));
  const box = history.getBoundingClientRect();
  if (box.left < 0 || box.right > window.innerWidth || !box.width || !box.height)
    throw new Error("Cannot reach the saved task list");
  if (stage === "saved") return { stage, width: window.innerWidth };
  history.click();
  await see("Delivery unconfirmed");
  await click("Refresh");
  await see("Verify the selected Cloud Agents account");
  await click("Refresh");
  if (follow) {
    const check = await until(() => document.querySelector(".hosted-follow input"));
    check.click();
    await until(() => check.checked);
    if (stage === "following") return capture();
    await until(
      () => document.querySelector('[role="status"].hosted-state')?.innerText === "Finished",
      50000,
    );
  }
  await click("Review cursor/result");
  await see("+returned change");
  if (stage === "review") return capture();
  await click("Close dialog");
  const saved = await button("Cloud tasks");
  await until(() => saved.innerText.includes("Saved diff"));
  saved.click();
  await click("Open saved diff");
  if (prune) {
    await button("Fetch saved diff");
    await see("Cursor and the saved commit with GitHub");
    if (document.body.innerText.includes("Create local branch"))
      throw new Error("Unverified branch");
    if (stage === "missing") return capture();
    await click("Try locally");
    await click("Fetch saved diff");
    await see("+returned change");
    if (stage === "restored") return capture();
  }
  await click("Create local branch");
  await see("argmax/hosted/" + head);
  return capture();
}
