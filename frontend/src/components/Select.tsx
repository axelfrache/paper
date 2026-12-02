import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useBackLayer } from "../lib/useBackLayer";

type Option<T extends string> = {
  value: T;
  label: string;
  description?: string;
};

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  describedBy,
  disabled = false,
}: {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  label: string;
  describedBy?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const expanded = open && !disabled;
  const selected = options.findIndex((option) => option.value === value);
  useBackLayer(expanded, () => setOpen(false));

  const show = () => {
    setActive(Math.max(0, selected));
    setOpen(true);
  };
  const choose = (index: number) => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    if (options[index] && options[index].value !== value)
      onChange(options[index].value);
  };

  useLayoutEffect(() => {
    if (disabled) setOpen(false);
    if (!expanded) return;
    const button = trigger.current!;
    const popup = menu.current!;
    const bounds = button.getBoundingClientRect();
    const width = Math.min(Math.max(bounds.width, 270), window.innerWidth - 24);
    popup.style.width = `${width}px`;
    const height = popup.getBoundingClientRect().height;
    const below = window.innerHeight - bounds.bottom - 12;
    const above = bounds.top - 12;
    const upward = below < height && above > below;
    popup.style.maxHeight = `${Math.max(0, upward ? above : below)}px`;
    popup.style.top = `${upward ? Math.max(12, bounds.top - Math.min(height, above) - 6) : bounds.bottom + 6}px`;
    popup.style.left = `${Math.max(12, Math.min(bounds.left, window.innerWidth - width - 12))}px`;
    const outside = (event: PointerEvent) => {
      if (
        !button.contains(event.target as Node) &&
        !popup.contains(event.target as Node)
      )
        setOpen(false);
    };
    const close = () => setOpen(false);
    const scroll = (event: Event) => {
      if (!popup.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [expanded, disabled]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="paper-select-trigger"
        role="combobox"
        aria-label={label}
        aria-describedby={describedBy}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-activedescendant={expanded ? `${id}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (expanded ? setOpen(false) : show())}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && expanded) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          } else if (event.key === "Tab") setOpen(false);
          else if (
            ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
          ) {
            event.preventDefault();
            if (!expanded) show();
            else
              setActive(
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? options.length - 1
                    : (active +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        options.length) %
                      options.length,
              );
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (expanded) choose(active);
            else show();
          } else if (
            event.key.length === 1 &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey
          ) {
            const index = options.findIndex((option) =>
              option.label.toLowerCase().startsWith(event.key.toLowerCase()),
            );
            if (index >= 0) {
              event.preventDefault();
              setActive(index);
              setOpen(true);
            }
          }
        }}
      >
        <span>{options[selected]?.label ?? value}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {expanded &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="listbox"
            aria-label={label}
            className="paper-select-menu"
          >
            {options.map((option, index) => (
              <div
                key={option.value}
                id={`${id}-${index}`}
                role="option"
                aria-selected={option.value === value}
                className={`paper-select-option${active === index ? " is-active" : ""}`}
                onPointerMove={() => setActive(index)}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <span>
                  <strong>{option.label}</strong>
                  {option.description && <small>{option.description}</small>}
                </span>
                {option.value === value && (
                  <Check size={16} aria-hidden="true" />
                )}
              </div>
            ))}
          </div>,
          trigger.current?.closest("dialog") ?? document.body,
        )}
    </>
  );
}
