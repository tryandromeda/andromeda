// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Registers the service worker on every page, keeps the bell's count live while
// pushes arrive, and runs the desktop notifications control ([data-push]).

(() => {
  if (window.__listsPwa) return;
  window.__listsPwa = true;
  if (!("serviceWorker" in navigator)) return;

  const ready = navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);
  const signedIn = () => document.querySelector(".notif-bell") !== null;
  const pushSupported = "PushManager" in window && "Notification" in window;

  // The service worker reports the unread count with each push
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type !== "unread") return;
    const unread = event.data.unread;
    for (const bell of document.querySelectorAll(".notif-bell")) {
      bell.classList.toggle("has-unread", unread > 0);
      let badge = bell.querySelector(".notif-badge");
      if (unread > 0) {
        if (!badge) {
          badge = document.createElement("span");
          badge.className = "notif-badge";
          bell.append(badge);
        }
        badge.textContent = unread > 99 ? "99+" : String(unread);
        bell.title = `${unread} unread notification${unread === 1 ? "" : "s"}`;
      } else {
        badge?.remove();
        bell.title = "Notifications";
      }
    }
  });

  function keyBytes(base64Url) {
    const binary = atob(base64Url.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  }

  async function subscription() {
    if (!pushSupported) return null;
    return (await ready).pushManager.getSubscription();
  }

  async function saveSubscription(sub) {
    const response = await fetch("/api/push/subscription", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sub.toJSON()),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "Couldn't save the subscription");
  }

  async function enable() {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return;
    const { publicKey } = await (await fetch("/api/push/key")).json();
    const registration = await ready;
    let sub = await registration.pushManager.getSubscription();
    // A subscription made with some other server key can't receive our pushes
    if (sub && sub.options?.applicationServerKey) {
      const current = new Uint8Array(sub.options.applicationServerKey);
      if (current.join() !== keyBytes(publicKey).join()) {
        await sub.unsubscribe();
        sub = null;
      }
    }
    sub ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    try {
      await saveSubscription(sub);
    } catch (error) {
      await sub.unsubscribe();
      throw error;
    }
  }

  async function disable() {
    const sub = await subscription();
    if (!sub) return;
    await fetch("/api/push/subscription", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => null);
    await sub.unsubscribe();
  }

  // Signing out stops this browser getting that account's notifications
  document.addEventListener("submit", async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.getAttribute("action") !== "/logout") return;
    if (form.dataset.pushCleared) return;
    event.preventDefault();
    form.dataset.pushCleared = "1";
    await Promise.race([disable().catch(() => null), new Promise((resolve) => setTimeout(resolve, 1500))]);
    form.submit();
  }, true);

  // Keep the server's copy current, and move it to whoever is signed in now
  if (signedIn() && pushSupported && Notification.permission === "granted") {
    subscription().then((sub) => sub && saveSubscription(sub)).catch(() => null);
  }

  const control = document.querySelector("[data-push]");
  if (!control) return;
  const status = control.querySelector("[data-push-status]");
  const toggle = control.querySelector("[data-push-toggle]");
  const test = control.querySelector("[data-push-test]");

  function show(text, { on = false, toggleLabel = null, canTest = false, error = false } = {}) {
    status.textContent = text;
    status.classList.toggle("error", error);
    control.classList.toggle("is-on", on);
    toggle.hidden = toggleLabel === null;
    if (toggleLabel) toggle.textContent = toggleLabel;
    test.hidden = !canTest;
  }

  async function render() {
    if (!pushSupported) {
      const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
      const standalone = window.matchMedia("(display-mode: standalone)").matches;
      show(ios && !standalone ?
        "On iPhone and iPad, add Lists to your Home Screen first (Share, then Add to Home Screen) and turn notifications on from there." :
        "This browser can't show notifications from websites.");
      return;
    }
    if (Notification.permission === "denied") {
      show("Notifications are blocked for this site. Allow them in your browser's site settings, then reload this page.");
      return;
    }
    const sub = await subscription();
    if (sub && Notification.permission === "granted") {
      show("On for this browser. New followers, comments, likes and pull requests pop up on your computer.", {
        on: true,
        toggleLabel: "Turn off",
        canTest: true,
      });
    } else {
      show("Off for this browser.", { toggleLabel: "Turn on" });
    }
  }

  async function busy(label, task) {
    toggle.disabled = true;
    test.disabled = true;
    status.textContent = label;
    try {
      await task();
      await render();
    } catch (error) {
      await render();
      show(error.message || "Something went wrong.", {
        on: control.classList.contains("is-on"),
        toggleLabel: toggle.hidden ? null : toggle.textContent,
        canTest: !test.hidden,
        error: true,
      });
    } finally {
      toggle.disabled = false;
      test.disabled = false;
    }
  }

  toggle.addEventListener("click", () => {
    const on = control.classList.contains("is-on");
    busy(on ? "Turning off…" : "Turning on…", on ? disable : enable);
  });

  test.addEventListener("click", () =>
    busy("Sending…", async () => {
      const response = await fetch("/api/push/test", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Couldn't send a test notification");
      if (result.sent === 0) throw new Error("The push service didn't accept the test. Try turning notifications off and on again.");
    })
  );

  render();
})();
