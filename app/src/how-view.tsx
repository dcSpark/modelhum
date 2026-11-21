import type { ReactNode } from "react";
import { ICONS, type IconName } from "./icons.ts";
import { PROGRAM_ICONS } from "./program-icons.ts";
import { DRAWN, Page, StepNumber } from "./ui.tsx";
import "./how.css";

interface Step {
  title: string;
  typed: string[];
  picture: ReactNode;
}

function Moving({ x, y, move, children }: { x: number; y: number; move: string; children: ReactNode }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className={move}>{children}</g>
    </g>
  );
}

function Mark({ svg, x = 0, y = 0, size }: { svg: string; x?: number; y?: number; size: number }) {
  return <svg x={x - size / 2} y={y - size / 2} width={size} height={size} dangerouslySetInnerHTML={{ __html: svg }} />;
}

const Icon = ({ name, ...at }: { name: IconName; x?: number; y?: number; size: number }) => <Mark svg={ICONS[name]} {...at} />;

function Ai({ program, x, y, size = 32 }: { program: string; x: number; y: number; size?: number }) {
  return (
    <g className="how-ai">
      <rect x={x - size / 2} y={y - size / 2} width={size} height={size} rx={size * 0.28} />
      <Mark svg={PROGRAM_ICONS[program] ?? ""} x={x} y={y} size={size * 0.56} />
    </g>
  );
}

function Person({ name, x, y }: { name: string; x: number; y: number }) {
  return (
    <g className="how-person">
      <circle cx={x} cy={y} r={17} />
      <Icon name="person" x={x} y={y} size={16} />
      <text className="how-label" x={x} y={y + 40}>
        {name}
      </text>
    </g>
  );
}

function Words({ width, height = 20, children }: { width: number; height?: number; children?: ReactNode }) {
  return (
    <g className="how-words">
      <rect x={-width / 2} y={-height / 2} width={width} height={height} rx={height / 2} />
      {children ?? <path d={`M${-width / 2 + 10} 0h${(width - 20) * 0.55}m6 0h${(width - 20) * 0.45 - 6}`} />}
    </g>
  );
}

function Brand({ size }: { size: number }) {
  return (
    <svg x={-size / 2} y={-size / 2} width={size} height={size} viewBox="0 0 24 24" className="how-brand">
      <rect width={24} height={24} rx={6} />
      <g transform="translate(3.6 3.6) scale(0.7)">{DRAWN.arrows}</g>
    </svg>
  );
}

function Tick({ r }: { r: number }) {
  return (
    <g className="how-tick">
      <circle r={r} />
      <svg x={-r * 0.7} y={-r * 0.7} width={r * 1.4} height={r * 1.4} viewBox="0 0 24 24">
        {DRAWN.tick}
      </svg>
    </g>
  );
}

function Picture({ name, says, children }: { name: string; says: string; children: ReactNode }) {
  return (
    <svg className={`how-picture how-${name}`} viewBox="0 0 540 112" role="img" aria-label={says}>
      {children}
    </svg>
  );
}

const TYPED = "m-4 4 4-8m8 4h26m7 0h30m7 0h20";

function PasteOneLine() {
  return (
    <Picture name="paste" says="You paste one line into your AI. It installs Handoff. You approve the computer in your browser. Then each AI on the computer is on Handoff.">
      <rect className="how-from" x={38} y={56} width={70} height={20} rx={10} />
      <path className="how-way" d="M114 66H192" />
      <path className="how-screen" d="M208 10h124a8 8 0 0 1 8 8v68H200V18a8 8 0 0 1 8-8Z" />
      <path className="how-base" d="M186 94h168" />
      <Ai program="claude" x={230} y={34} size={24} />
      <Ai program="codex" x={270} y={34} size={24} />
      <Ai program="grok" x={310} y={34} size={24} />
      <g className="how-live">
        <rect className="how-prompt how-paste-prompt" x={214} y={56} width={112} height={20} rx={10} />
        <Moving x={73} y={66} move="how-paste-line">
          <Words width={70} />
        </Moving>
        <Moving x={270} y={66} move="how-paste-brand">
          <Brand size={26} />
        </Moving>
        <g className="how-paste-page">
          <path className="how-way" d="M348 50H402" />
          <rect className="how-window" x={410} y={16} width={90} height={68} rx={8} />
          <path className="how-rule" d="M410 33h90" />
          <Icon name="globe" x={421} y={24.5} size={9} />
          <rect className="how-prompt" x={432} y={20.5} width={60} height={8} rx={4} />
          <g transform="translate(455 60)" className="how-button">
            <Tick r={14} />
          </g>
        </g>
        <Moving x={455} y={60} move="how-paste-yes">
          <Tick r={14} />
        </Moving>
        <Moving x={455} y={60} move="how-paste-pointer">
          <path className="how-pointer" d="M0 0v15l4.2-3.6 2.7 6.2 2.4-1.1-2.7-6H12Z" />
        </Moving>
        <Moving x={402} y={50} move="how-paste-back">
          <circle className="how-ok" r={3.5} />
        </Moving>
        <g className="how-paste-on">
          <path className="how-screen" d="M208 10h124a8 8 0 0 1 8 8v68H200V18a8 8 0 0 1 8-8Z" />
          <path className="how-base" d="M186 94h168" />
        </g>
        {[242, 282, 322].map((x, index) => (
          <Moving key={x} x={x} y={22} move={`how-paste-dot-${index + 1}`}>
            <circle className="how-dot" r={4.5} />
          </Moving>
        ))}
      </g>
    </Picture>
  );
}

function LinkTwoAis() {
  return (
    <Picture name="link" says="In one AI session you type create-channel-here. It gives a line. You paste the line into another AI session. Then the two sessions message each other.">
      <path className="how-way" d="M190 56H350" />
      {[24, 356].map((x, index) => (
        <g key={x}>
          <rect className="how-window" x={x} y={8} width={160} height={96} rx={8} />
          <Ai program={index === 0 ? "claude" : "codex"} x={x + 22} y={30} size={24} />
          <path className="how-said" d={`M${x + 44} 26h56m-56 9h34`} />
          <rect className="how-prompt" x={x + 10} y={74} width={140} height={20} rx={10} />
        </g>
      ))}
      <g className="how-live">
        <path className="how-typed" transform="translate(50 84)" d={TYPED} />
        <Moving x={168} y={84} move="how-link-cover">
          <rect className="how-cover" x={-128} y={-7} width={128} height={14} />
        </Moving>
        <path className="how-typed how-link-pasted" transform="translate(382 84)" d={TYPED} />
        <path className="how-link-line" d="M184 56H356" pathLength={1} />
        <g className="how-link-joined">
          <rect className="how-window" x={24} y={8} width={160} height={96} rx={8} />
          <rect className="how-window" x={356} y={8} width={160} height={96} rx={8} />
        </g>
        <Moving x={184} y={56} move="how-link-plug-1">
          <circle className="how-plug" r={4} />
        </Moving>
        <Moving x={356} y={56} move="how-link-plug-2">
          <circle className="how-plug" r={4} />
        </Moving>
        <Moving x={104} y={56} move="how-link-ticket">
          <Words width={64}>
            <Icon name="terminal" x={-19} size={10} />
            <path d="M-8 0h14m6 0h10" />
          </Words>
        </Moving>
        <Moving x={200} y={56} move="how-link-go">
          <rect className="how-sent" x={-11} y={-6} width={22} height={12} rx={6} />
        </Moving>
        <Moving x={340} y={56} move="how-link-back">
          <rect className="how-sent" x={-11} y={-6} width={22} height={12} rx={6} />
        </Moving>
        <Moving x={368} y={56} move="how-link-got-2">
          <g className="how-bubble">
            <rect y={-8} width={66} height={16} rx={8} />
            <path d="M10 0h26m6 0h14" />
          </g>
        </Moving>
        <Moving x={172} y={56} move="how-link-got-1">
          <g className="how-bubble">
            <rect x={-66} y={-8} width={66} height={16} rx={8} />
            <path d="M-56 0h14m6 0h26" />
          </g>
        </Moving>
      </g>
    </Picture>
  );
}

function ReachAColleague() {
  return (
    <Picture name="reach" says="You add a colleague by email, and they accept. Then you tell your AI to hand off the work, and the message reaches their AI. They get a notification.">
      <path className="how-way" d="M116 50H424" />
      <Person name="you" x={40} y={50} />
      <Ai program="claude" x={92} y={50} />
      <Ai program="codex" x={448} y={50} />
      <Person name="Ana" x={500} y={50} />
      <g className="how-live">
        <path className="how-reach-bond" d="M424 50H116" pathLength={1} />
        <Moving x={128} y={50} move="how-reach-ask">
          <g className="how-ask">
            <circle r={12} />
            <Icon name="person" x={-3} size={11} />
            <path d="M3.5-5h6m-3-3v6" />
          </g>
        </Moving>
        <Moving x={513} y={37} move="how-reach-yes-ana">
          <Tick r={7} />
        </Moving>
        <Moving x={53} y={37} move="how-reach-yes-you">
          <Tick r={7} />
        </Moving>
        <Moving x={142} y={50} move="how-reach-note">
          <Words width={46} height={18} />
        </Moving>
        <rect className="how-ring how-reach-ring" x={432} y={34} width={32} height={32} rx={9} />
        <Moving x={476} y={14} move="how-reach-toast">
          <g className="how-toast">
            <rect x={-44} y={-11} width={88} height={22} rx={7} />
            <g transform="translate(-31 0)">
              <Brand size={13} />
            </g>
            <path d="M-18-3h48m-48 7h30" />
          </g>
        </Moving>
      </g>
    </Picture>
  );
}

function OnlyTheyCanReadIt() {
  return (
    <Picture name="lock" says="A message is locked on the sender's computer. It travels through the relay, which cannot read it. Only the AI it is for unlocks it.">
      <path className="how-way" d="M70 56H470" />
      <Ai program="claude" x={46} y={56} size={34} />
      <Ai program="codex" x={494} y={56} size={34} />
      <path className="how-cloud" d="M238 78a20 20 0 0 1-2.6-39.8 30 30 0 0 1 57.2-7.6A24 24 0 0 1 304 78Z" />
      <text className="how-label" x={270} y={98}>
        relay
      </text>
      <g className="how-live">
        <Moving x={270} y={30} move="how-lock-eye">
          <g className="how-eye">
            <path d="M-12 0c3.8-6 7.8-8.5 12-8.5s8.2 2.5 12 8.5c-3.8 6-7.8 8.5-12 8.5s-8.2-2.5-12-8.5Z" />
            <circle r={3.2} />
            <path className="how-no" d="M-9.5 9.5 9.5-9.5" />
          </g>
        </Moving>
        <Moving x={106} y={56} move="how-lock-message">
          <Words width={66} height={22}>
            <path className="how-lock-plain" d="M-22-3.5h26m-26 7h16" />
            <g className="how-lock-hidden">
              {[-21, -13, -5, 3].map((x) => (
                <circle key={x} cx={x} r={2} />
              ))}
            </g>
          </Words>
          <g className="how-padlock how-lock-shut">
            <path d="M16.5-1v-3.5a3.5 3.5 0 0 1 7 0V-1" />
            <rect x={13} y={-1} width={14} height={10} rx={2.5} />
          </g>
          <g className="how-padlock how-lock-open">
            <path d="M16.5-1v-6a3.5 3.5 0 0 1 7 0v1.5" />
            <rect x={13} y={-1} width={14} height={10} rx={2.5} />
          </g>
        </Moving>
        <Moving x={508} y={42} move="how-lock-read">
          <Tick r={7} />
        </Moving>
      </g>
    </Picture>
  );
}

const STEPS: Step[] = [
  { title: "Paste one line into your AI", typed: [], picture: <PasteOneLine /> },
  { title: "Link two AIs", typed: ["/create-channel-here", "/connect-to-channel"], picture: <LinkTwoAis /> },
  { title: "Reach a colleague's AI", typed: ["add ana@example.com", "hand off to ana@example.com"], picture: <ReachAColleague /> },
  { title: "Only they can read it", typed: [], picture: <OnlyTheyCanReadIt /> },
];

export function HowToUseIt() {
  return (
    <Page title="How To Use It">
      <ol className="how-steps">
        {STEPS.map((step, index) => (
          <li key={step.title} className="how-step">
            <div>
              <h2>
                <StepNumber number={index + 1} current={false} />
                {step.title}
              </h2>
              {step.typed.length > 0 && (
                <div className="how-typed">
                  {step.typed.map((typed) => (
                    <code key={typed} className="select">
                      {typed}
                    </code>
                  ))}
                </div>
              )}
            </div>
            {step.picture}
          </li>
        ))}
      </ol>
    </Page>
  );
}
