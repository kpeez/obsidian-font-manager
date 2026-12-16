import type { FontManagerHostPort } from "../types";
import { createIconElement } from "./icons";

export interface MountedComponent {
  readonly element: HTMLElement;
  refresh(): void;
  dispose(): void;
}

const ONBOARDING_STEPS: readonly string[] = [
  "Choose or open the fonts folder.",
  "Drop font files in the folder, or import them.",
  "Pick one font for Interface, Text, and Monospace below."
];

export function mountOnboarding(
  container: HTMLElement,
  host: FontManagerHostPort
): MountedComponent {
  const wrapper = document.createElement("div");
  wrapper.className = "fm-onboarding";
  container.appendChild(wrapper);

  const controller = new AbortController();
  const { signal } = controller;
  let disposed = false;
  let dismissedOverride: boolean | null = null;

  function ignoreRejection(run: () => Promise<unknown>): void {
    try {
      void Promise.resolve(run()).catch(() => undefined);
    } catch {
      return;
    }
  }

  function render(): void {
    if (disposed) {
      return;
    }
    const dismissed = dismissedOverride ?? host.getSettings().onboardingDismissed;
    wrapper.replaceChildren();

    if (!dismissed) {
      const card = document.createElement("div");
      card.className = "fm-onboarding-card";
      card.setAttribute("data-testid", "onboarding-card");

      const title = document.createElement("h3");
      title.textContent = "Add your fonts";

      const list = document.createElement("ol");
      for (const step of ONBOARDING_STEPS) {
        const item = document.createElement("li");
        item.textContent = step;
        list.appendChild(item);
      }

      const dismissButton = document.createElement("button");
      dismissButton.type = "button";
      dismissButton.setAttribute("data-testid", "onboarding-dismiss");
      dismissButton.appendChild(createIconElement("chevron-down"));
      const dismissLabel = document.createElement("span");
      dismissLabel.textContent = "Dismiss";
      dismissButton.appendChild(dismissLabel);
      dismissButton.addEventListener(
        "click",
        () => {
          dismissedOverride = true;
          ignoreRejection(() => host.setOnboardingDismissed(true));
          render();
        },
        { signal }
      );

      card.append(title, list, dismissButton);
      wrapper.appendChild(card);
      return;
    }

    const restoreButton = document.createElement("button");
    restoreButton.type = "button";
    restoreButton.className = "fm-onboarding-restore";
    restoreButton.setAttribute("data-testid", "onboarding-restore");
    restoreButton.appendChild(createIconElement("help-circle"));
    const restoreLabel = document.createElement("span");
    restoreLabel.textContent = "Setup guide";
    restoreButton.appendChild(restoreLabel);
    restoreButton.addEventListener(
      "click",
      () => {
        dismissedOverride = false;
        ignoreRejection(() => host.setOnboardingDismissed(false));
        render();
      },
      { signal }
    );
    wrapper.appendChild(restoreButton);
  }

  render();

  return {
    element: wrapper,
    refresh(): void {
      if (disposed) {
        return;
      }
      dismissedOverride = null;
      render();
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      controller.abort();
      wrapper.replaceChildren();
    }
  };
}
