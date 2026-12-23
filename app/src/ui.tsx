// The pieces the window is built from: icons, cards, buttons, sheets, and the questions the app
// asks before a change. Their look is in theme.css.

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent as ReactClipboardEvent, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { ICONS, type IconName } from "./icons.ts";
import { backTo, PROGRAMS, SECTIONS, type AppModel, type State } from "./model.ts";
import { PROGRAM_ICONS } from "./program-icons.ts";
import { FLAVOR } from "../../client/src/flavor.ts";

// ---- the model ----

const Model = createContext<AppModel | null>(null);
export const ModelProvider = Model.Provider;

/** The app's model, and what it knows now. A view that calls this is drawn again after every change. */
export function useModel(): { model: AppModel; state: State } {
  const model = useContext(Model);
  if (!model) throw new Error("no model");
  const state = useSyncExternalStore(model.watch, () => model.state);
  return { model, state };
}

// ---- icons ----

/** One of the design system's icons, in the colour of the text around it. */
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  // The icons are this app's own files, so their markup is the app's and not a sender's.
  return <span className="icon" style={{ width: size, height: size }} aria-hidden dangerouslySetInnerHTML={{ __html: ICONS[name] }} />;
}

export function ProgramMark({ program, className = "icon" }: { program: string; className?: string }) {
  return <span className={className} aria-hidden dangerouslySetInnerHTML={{ __html: PROGRAM_ICONS[program] ?? "" }} />;
}

/**
 * "Works with" and the mark of each program Modelhum installs its skill for. The program's name
 * shows under its mark on hover, drawn here, because a webview need not show a title's tooltip.
 */
export function WorksWith() {
  return (
    <div className="row works-with">
      <span className="small tertiary">Works with</span>
      {PROGRAMS.map((program) => {
        const svg = PROGRAM_ICONS[program.id];
        return (
          <span key={program.id} className="program" role="img" aria-label={program.name} data-name={program.name}>
            {/* The marks are this app's own files, as the icons are. */}
            {svg ? <span className="icon" style={{ width: 16, height: 16 }} aria-hidden dangerouslySetInnerHTML={{ __html: svg }} /> : <span className="small">{program.name}</span>}
          </span>
        );
      })}
    </div>
  );
}

// The marks below are not in the design system's icon file. They are drawn here.
const DRAWN = {
  mark: (
    <>
      <path d="M6.5 13.4C8.5 17.4 10.5 17.4 12 12c1.5-5.4 3.5-5.4 5.5-1.4" opacity="0.45" />
      <path d="M6.5 10.6C8.5 6.6 10.5 6.6 12 12c1.5 5.4 3.5 5.4 5.5 1.4" />
      <circle cx="4.5" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <circle cx="19.5" cy="12" r="2.2" fill="currentColor" stroke="none" />
    </>
  ),
  laptop: <path d="M5.5 5h13A1.5 1.5 0 0 1 20 6.5V15H4V6.5A1.5 1.5 0 0 1 5.5 5ZM2 18.5h20" />,
  desktop: <path d="M4.5 4h15A1.5 1.5 0 0 1 21 5.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 14.5v-9A1.5 1.5 0 0 1 4.5 4ZM12 16v4m-3.5 0h7" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  back: <path d="m15 6-6 6 6 6" />,
  tick: <path d="m5 12.5 4.5 4.5L19 7" />,
} as const;

export function Drawn({ name, size = 16, weight = 1.8 }: { name: keyof typeof DRAWN; size?: number; weight?: number }) {
  return (
    <span className="icon" style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round">
        {DRAWN[name]}
      </svg>
    </span>
  );
}

export function Star({ size = 11 }: { size?: number }) {
  return (
    <span className="icon warn" style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 24 24" fill="currentColor">
        <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2Z" />
      </svg>
    </span>
  );
}

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span className="mark" style={{ "--size": size } as CSSProperties}>
      <Drawn name="mark" size={size * 0.84} weight={2.2} />
      {FLAVOR.name !== "production" && <span className="mark-badge">{FLAVOR.app.replace(/^Modelhum /, "")}</span>}
    </span>
  );
}

/** A laptop for the computer the app runs on, and a computer for any other. */
export function ComputerMark({ here, size = 20 }: { here: boolean; size?: number }) {
  return <Drawn name={here ? "laptop" : "desktop"} size={size * 1.3} weight={1.5} />;
}

// ---- small pieces ----

/** A small rounded label, such as "delivered" or "signed in". */
export function Pill({ text, tone = "tertiary", title }: { text: string; tone?: "tertiary" | "good" | "warn" | "brand" | "accent"; title?: string }) {
  const color = tone === "brand" ? "var(--brand)" : tone === "accent" ? "var(--accent)" : null;
  return (
    <span className={`pill ${color ? "" : tone}`} style={color ? { color } : undefined} title={title}>
      {text}
    </span>
  );
}

/**
 * The version of Modelhum on a computer, and a mark when it is older than the one on the computer
 * the app runs on (rule P-23). A computer's version is known once a message from it opens here.
 */
export function VersionLabel({ email, device }: { email: string; device: string }) {
  const { model } = useModel();
  const said = model.versionSaid(email, device);
  const local = model.state.status;
  const here = device === local?.device && email.toLowerCase() === local.email?.toLowerCase();
  const lastSeen = !here && model.modelhumVersion(email, device) !== null;
  return (
    <span className="row tertiary" style={{ gap: 6, fontSize: 12 }} title={said.help}>
      <span className="cut">{lastSeen ? `Last seen with ${said.label}` : said.label}</span>
      {said.older && <Pill text="older" tone="warn" />}
    </span>
  );
}

export function VerifiedMark({ verified }: { verified: boolean | null }) {
  if (verified === true) return <Pill text="Signed in" tone="good" />;
  if (verified === false) return <Pill text="Not verified" tone="warn" />;
  return null;
}

export const Spinner = () => <span className="spinner" role="status" aria-label="Working" />;

/** A raised panel with the design system's border and corner radius. `rows` lays its children out as rows with a line between them. */
export function Card({ children, rows = false, className = "" }: { children: ReactNode; rows?: boolean; className?: string }) {
  return <div className={`card ${rows ? "rows" : ""} ${className}`}>{children}</div>;
}

/** The number of a step in a circle, filled while it is the step to take. */
export const StepNumber = ({ number, current }: { number: number; current: boolean }) => <span className={`number ${current ? "current" : ""}`}>{number}</span>;

/** A switch with what it switches. */
export function Switch({ label, on, change }: { label: string; on: boolean; change: (on: boolean) => void }) {
  return (
    <label className="switch">
      <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => change(!on)} />
      <span>{label}</span>
    </label>
  );
}

/** Text in a sunken box with a copy button: an install prompt, a command, an address. */
export function CopyBox({ text, mono = true, oneLine = false }: { text: string; mono?: boolean; oneLine?: boolean }) {
  return (
    <div className={`copybox ${oneLine ? "one-line" : ""}`}>
      <span className={`said select ${mono ? "mono" : ""}`} title={oneLine ? text : undefined}>
        {text}
      </span>
      <CopyButton text={text} />
    </div>
  );
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setCopied(false);
    setFailed(false);
  }, [text]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // A web view that keeps the clipboard to itself still copies what is selected.
      const holder = document.createElement("textarea");
      holder.value = text;
      document.body.append(holder);
      holder.select();
      try {
        if (!document.execCommand("copy")) return setFailed(true);
      } catch {
        return setFailed(true);
      } finally {
        holder.remove();
      }
    }
    setFailed(false);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <button type="button" className={label ? "button row copy-invitation" : `copy ${copied ? "done" : ""}`} onClick={() => void copy()} title={label ?? "Copy"} aria-live="polite">
      <Icon name={copied ? "check" : "copy"} size={label ? 16 : 13} />
      {failed ? "Copy failed. Try again" : copied ? "Copied" : label ?? "Copy"}
    </button>
  );
}

export function Empty({ icon, title, text, action }: { icon: IconName; title: string; text: string; action?: { title: string; run: () => void } }) {
  return (
    <div className="empty">
      <span className="tertiary">
        <Icon name={icon} size={30} />
      </span>
      <h2 className="display" style={{ fontSize: 16 }}>
        {title}
      </h2>
      <p className="secondary">{text}</p>
      {action && (
        <button type="button" className="button" style={{ marginTop: 4 }} onClick={action.run}>
          {action.title}
        </button>
      )}
    </div>
  );
}

/**
 * A section's page: its title, a button at the top right for what the page adds, and its cards.
 * A screen that another one opens has a Back control above its title, as on iOS.
 */
export function Page({ title, action, children }: { title: string; action?: { title: string; run: () => void }; children: ReactNode }) {
  const { model, state } = useModel();
  const back = SECTIONS.find((section) => section.id === backTo(state.section));
  return (
    <div className="page scroll">
      <div className="inner">
        <div className="column" style={{ gap: 4 }}>
          {back && (
            <button type="button" className="back row" aria-label={`Back to ${back.title}`} onClick={() => model.set({ section: back.id })}>
              <Drawn name="back" size={18} weight={2.4} />
              {back.title}
            </button>
          )}
          <div className="row top" style={{ paddingBottom: 2 }}>
            <h1 className="display page-title">{title}</h1>
            <span className="spacer" />
            {action && (
              <button type="button" className="button row" style={{ gap: 5 }} onClick={action.run}>
                <Icon name="plus" size={13} />
                {action.title}
              </button>
            )}
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export const graphemes = new Intl.Segmenter();

/**
 * One line of text that loses its middle when it does not fit, so that its start and its end
 * stay: an address keeps its agent, and "Claude Code ↔ Codex" its second AI.
 */
export function MiddleCut({ text, className = "", style, title }: { text: string; className?: string; style?: CSSProperties; title?: string }) {
  const middle = graphemes.segment(text).containing(Math.ceil(text.length / 2) - 1);
  const half = middle ? middle.index + middle.segment.length : 0;
  // The two halves are boxes of their own, so the browser copies a line break between them. The text itself is one line.
  const copy = (event: ReactClipboardEvent<HTMLSpanElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !event.currentTarget.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    event.clipboardData.setData("text/plain", selection.toString().replace(/\n/g, ""));
    event.preventDefault();
  };
  return (
    <span className={`middle-cut ${className}`} style={style} title={title} onCopy={copy}>
      <span className="head">{text.slice(0, half)}</span>
      <span className="tail">
        <span dir="ltr">{text.slice(half)}</span>
      </span>
    </span>
  );
}

// ---- what is shown over the window ----

function Over({ close, accept, children }: { close?: () => void; accept?: () => void; children: ReactNode }) {
  const scrim = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      const action = event.key === "Escape" ? close : event.key === "Enter" ? accept : undefined;
      if (!action || event.isComposing || event.repeat) return;
      const layers = document.querySelectorAll(".scrim");
      if (scrim.current !== layers[layers.length - 1]) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      action();
    };
    window.addEventListener("keydown", pressed, true);
    return () => window.removeEventListener("keydown", pressed, true);
  }, [close, accept]);
  return <div className="scrim" ref={scrim}>{children}</div>;
}

/** A sheet in the app's look: what it asks, and a bar at the bottom with its buttons. */
export function Sheet({ width = 540, close, buttons, children, className = "" }: { width?: number; close?: () => void; buttons: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Over close={close}>
      <div className={`sheet ${className}`} style={{ width }} role="dialog" aria-modal>
        <div className="body">{children}</div>
        <div className="buttons">{buttons}</div>
      </div>
    </Over>
  );
}

/**
 * A question the app asks before a change, or something it tells: a title, what it means, and
 * its buttons. With `field`, it also takes a line of text, which the first button gets.
 */
export function Question({
  title,
  text,
  confirm,
  danger = false,
  cancel = "Cancel",
  field,
  close,
}: {
  title: string;
  text: string;
  /** The button that goes ahead, and what it does. Without one, the question only tells. */
  confirm?: { title: string; run: (typed: string) => void };
  danger?: boolean;
  cancel?: string;
  field?: { placeholder: string; start: string };
  close: () => void;
}) {
  const [typed, setTyped] = useState(field?.start ?? "");
  const go = () => {
    close();
    confirm?.run(typed);
  };
  return (
    <Over close={close} accept={!field && !confirm ? close : undefined}>
      <div className="sheet question" role="alertdialog" aria-modal>
        <div className="body">
          <h2 className="display select" style={{ fontSize: 14, overflowWrap: "anywhere" }}>
            {title}
          </h2>
          <p className="secondary select as-written" style={{ margin: 0 }}>
            {text}
          </p>
          {field && <input className="field" style={{ marginTop: 6 }} autoFocus placeholder={field.placeholder} value={typed} onChange={(event) => setTyped(event.target.value)} onKeyDown={(event) => event.key === "Enter" && go()} />}
        </div>
        <div className="buttons">
          <button type="button" className="button quiet" autoFocus={!confirm && !field} onClick={close}>
            {confirm ? cancel : "OK"}
          </button>
          {confirm && (
            <button type="button" className="button" style={danger ? { background: "var(--danger)" } : undefined} onClick={go}>
              {confirm.title}
            </button>
          )}
        </div>
      </div>
    </Over>
  );
}

/**
 * Something the app tells in a corner of the window, which stays usable. It stays until the person
 * closes it, because they can need its text while they work in another program.
 */
export function Toast({ title, text, close }: { title: string; text: string | null; close: () => void }) {
  // A screen reader announces what changes inside a live region that is already on the page:
  // https://developer.mozilla.org/docs/Web/Accessibility/ARIA/Guides/Live_regions
  return (
    <div className="toast-region" role="status">
      {text !== null && (
        <div className="toast">
          <div className="body">
            <h2 className="display select">{title}</h2>
            <p className="secondary select as-written">{text}</p>
          </div>
          <button type="button" className="close" aria-label="Close" title="Close" onClick={close}>
            <Icon name="close" size={11} />
          </button>
        </div>
      )}
    </div>
  );
}

export interface MenuItem {
  title: string;
  run?: () => void;
  danger?: boolean;
  /** A line that only says how things are, with a tick in front. */
  ticked?: boolean;
}

/** The items of a menu. A press closes the menu, then does what the item does. */
function MenuItems({ items, done, style }: { items: MenuItem[]; done: () => void; style?: CSSProperties }) {
  return (
    <div className="items" role="menu" style={style}>
      {items.map((item) => (
        <button
          type="button"
          role="menuitem"
          key={item.title}
          disabled={!item.run}
          className={item.danger ? "danger-text" : ""}
          onClick={() => {
            done();
            item.run?.();
          }}
        >
          {item.ticked && <Drawn name="tick" size={12} weight={2.4} />}
          {item.title}
        </button>
      ))}
    </div>
  );
}

/** Closes what is open on a press anywhere else, and on Escape. */
function useCloses(open: boolean, close: () => void) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const elsewhere = (event: MouseEvent) => {
      if (!place.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("mousedown", elsewhere);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", elsewhere);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", close);
    };
  }, [open, close]);
  return place;
}

/** The three dots at the end of a row, or a word such as Change, and what they open. */
export function Menu({ items, label }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const place = useCloses(open, () => setOpen(false));
  return (
    <div className={`menu ${open ? "open" : ""}`} ref={place}>
      {label === undefined ? (
        <button type="button" aria-label="More" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="more" size={14} />
        </button>
      ) : (
        <button type="button" className="link labelled" aria-expanded={open} onClick={() => setOpen(!open)}>
          {label}
        </button>
      )}
      {open && <MenuItems items={items} done={() => setOpen(false)} />}
    </div>
  );
}

/**
 * What a right-click on a row opens, where the pointer is. `open` goes on the row's
 * onContextMenu, and `menu` next to the row.
 */
export function useContextMenu(items: MenuItem[]): { open: (event: ReactMouseEvent) => void; menu: ReactNode } {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const place = useCloses(at !== null, () => setAt(null));
  const open = (event: ReactMouseEvent) => {
    event.preventDefault();
    if (items.length > 0) setAt({ x: event.clientX, y: event.clientY });
  };
  const menu =
    at === null ? null : (
      <div className="menu open" ref={place} style={{ position: "fixed", left: at.x, top: at.y, zIndex: 30 }}>
        <MenuItems items={items} done={() => setAt(null)} style={{ position: "static" }} />
      </div>
    );
  return { open, menu };
}

/** When a message was sent, as a person says it: today's with the time, older ones with the date. */
export function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;
  return `${date.toLocaleDateString(undefined, { dateStyle: "medium" })} at ${time}`;
}
