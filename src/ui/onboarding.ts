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
  "Pick one font for interface, text, and monospace below."
];

export function mountOnboarding(
  container: HTMLElement,
  host: FontManagerHostPort
): MountedComponent {
  const wrapper = createDiv();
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
      const card = createDiv();
      card.className = "fm-onboarding-card";
      card.setAttribute("data-testid", "onboarding-card");

      const title = createDiv({
        cls: "fm-onboarding-title",
        text: "Add your fonts",
        attr: { role: "heading", "aria-level": "3" }
      });

      const list = createEl("ol");
      for (const step of ONBOARDING_STEPS) {
        const item = createEl("li");
        item.textContent = step;
        list.appendChild(item);
      }

      const dismissButton = createEl("button");
      dismissButton.type = "button";
      dismissButton.setAttribute("data-testid", "onboarding-dismiss");
      dismissButton.appendChild(createIconElement("chevron-down"));
      const dismissLabel = createSpan();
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

    const restoreButton = createEl("button");
    restoreButton.type = "button";
    restoreButton.className = "fm-onboarding-restore";
    restoreButton.setAttribute("data-testid", "onboarding-restore");
    restoreButton.appendChild(createIconElement("help-circle"));
    const restoreLabel = createSpan();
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
