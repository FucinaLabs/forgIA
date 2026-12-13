export interface AltShortcutOptions {
  onDigit?: (index: number) => void;
  onKey?: Record<string, () => void>;
}

export function useAltShortcuts(
  handler: ((index: number) => void) | AltShortcutOptions,
) {
  const options: AltShortcutOptions =
    typeof handler === "function" ? { onDigit: handler } : handler;
  const visible = ref(false);
  let revealTimer: ReturnType<typeof setTimeout> | undefined;

  function clearReveal() {
    if (revealTimer) {
      clearTimeout(revealTimer);
      revealTimer = undefined;
    }
  }

  function hide() {
    clearReveal();
    visible.value = false;
  }

  function isBlockedTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (
      target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
    )
      return true;
    return Boolean(document.querySelector('[role="dialog"]'));
  }

  function onKeyDown(event: KeyboardEvent) {
    if (
      event.key === "Alt" &&
      !event.repeat &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      if (isBlockedTarget(event.target)) return;
      clearReveal();
      revealTimer = setTimeout(() => {
        visible.value = true;
      }, 120);
      return;
    }

    if (!event.altKey || event.ctrlKey || event.metaKey) {
      hide();
      return;
    }

    if (isBlockedTarget(event.target)) return;

    const digitMatch = /^Digit([1-9])$/.exec(event.code);
    if (digitMatch && options.onDigit) {
      event.preventDefault();
      hide();
      options.onDigit(Number(digitMatch[1]) - 1);
      return;
    }

    const keyHandler = options.onKey?.[event.code];
    if (keyHandler) {
      event.preventDefault();
      hide();
      keyHandler();
    }
  }

  function onKeyUp(event: KeyboardEvent) {
    if (event.key === "Alt" || !event.altKey) hide();
  }

  function onVisibilityChange() {
    if (document.hidden) hide();
  }

  if (import.meta.client) {
    onMounted(() => {
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp);
      window.addEventListener("blur", hide);
      document.addEventListener("visibilitychange", onVisibilityChange);
    });
    onScopeDispose(() => {
      hide();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  }

  return { visible: readonly(visible) };
}
