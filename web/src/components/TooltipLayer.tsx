import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Hover delay before a tooltip shows (keyboard focus shows it at once). */
const SHOW_DELAY_MS = 300;
/** Gap between the control and its tooltip, and the minimum distance from the window edge. */
const GAP = 6;
const EDGE = 8;

interface Tip {
  text: string;
  anchor: DOMRect;
}

/**
 * One tooltip for the whole interface: any element with `data-tooltip` shows its text on
 * hover (after a short delay) or on keyboard focus, below the element (above when there
 * is no room), kept inside the window. It is rendered at the top level, so a control's
 * clipping container (a segmented group's rounded border) never cuts it off. The text is
 * also the element's accessible name or description, so it is hidden from screen readers.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: number | undefined;
    let current: Element | null = null;
    const hide = () => {
      window.clearTimeout(timer);
      current = null;
      setTip(null);
    };
    const show = (el: Element) => {
      const text = el.getAttribute("data-tooltip");
      if (!text) return hide();
      setTip({ text, anchor: el.getBoundingClientRect() });
    };
    const target = (e: Event) => (e.target instanceof Element ? e.target.closest("[data-tooltip]") : null);

    const onOver = (e: PointerEvent) => {
      const el = target(e);
      if (el === current) return;
      window.clearTimeout(timer);
      current = el;
      if (!el) return setTip(null);
      setTip(null);
      timer = window.setTimeout(() => current === el && show(el), SHOW_DELAY_MS);
    };
    const onOut = (e: PointerEvent) => {
      if (current && !(e.relatedTarget instanceof Node && current.contains(e.relatedTarget))) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const el = target(e);
      if (el && el.matches(":focus-visible")) {
        window.clearTimeout(timer);
        current = el;
        show(el);
      }
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();

    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);

  // Measure the tooltip, then place it: centred below the control, flipped above when it
  // would leave the window, and shifted sideways to stay inside it.
  useLayoutEffect(() => {
    if (!tip || !box.current) return setPosition(null);
    const { width, height } = box.current.getBoundingClientRect();
    const { anchor } = tip;
    const below = anchor.bottom + GAP;
    const top = below + height > window.innerHeight - EDGE ? anchor.top - GAP - height : below;
    const centred = anchor.left + anchor.width / 2 - width / 2;
    const left = Math.min(Math.max(EDGE, centred), window.innerWidth - EDGE - width);
    setPosition({ left, top });
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={box} className="tooltip" aria-hidden="true" style={position ? { left: position.left, top: position.top } : { left: -9999, top: -9999 }}>
      {tip.text}
    </div>,
    document.body,
  );
}
