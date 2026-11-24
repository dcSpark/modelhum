import { useState } from "react";
import { BrandMark, Drawn, Icon, Page, ProgramMark, useModel } from "./ui.tsx";
import "./welcome.css";

const examples = [
  {
    label: "Run low on credits",
    claude: "I fixed double charges. I'm almost out of credits.",
    codex: "I'll take over and test payment retries.",
  },
  {
    label: "Review a change",
    claude: "I changed the login response. Can your app still read it?",
    codex: "It expects user.id. The new response puts it under account.id.",
  },
  {
    label: "Explore an idea",
    claude: "How did your desktop app handle undo?",
    codex: "We kept deleted files in Trash so undo worked after a restart.",
  },
] as const;

export function Welcome() {
  const { model } = useModel();
  const [example, setExample] = useState<(typeof examples)[number]>(examples[0]);
  return (
    <Page title="Welcome">
      <div className="welcome">
        <p className="welcome-lead">Your AIs can talk, even on different computers.</p>
        <div className="welcome-example">
          <label htmlFor="welcome-example">Example</label>
          <select
            id="welcome-example"
            className="picker"
            value={example.label}
            onChange={(event) => {
              const selected = examples.find(({ label }) => label === event.currentTarget.value);
              if (selected) setExample(selected);
            }}
          >
            {examples.map(({ label }) => <option key={label}>{label}</option>)}
          </select>
        </div>
        <figure className="welcome-illustration" aria-live="polite" aria-atomic="true">
          <div className="welcome-chat">
            <div className="welcome-chat-title"><ProgramMark program="claude" /> Claude Code</div>
            <div className="welcome-chat-messages">
              <span className="welcome-message">{example.claude}</span>
            </div>
          </div>
          <svg className="welcome-tracks" aria-hidden viewBox="0 0 720 208" preserveAspectRatio="none" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <g className="welcome-track-out">
              <path d="M216 72h29q9 0 15 6l10 10q6 6 15 6h150q9 0 15-6l10-10q6-6 15-6h29M482 68l4 4-4 4" />
              <circle cx="216" cy="72" r="3" />
              <circle cx="504" cy="72" r="3" />
            </g>
            <g className="welcome-track-back">
              <path d="M504 136h-29q-9 0-15-6l-10-10q-6-6-15-6H285q-9 0-15 6l-10 10q-6 6-15 6h-29M238 132l-4 4 4 4" />
              <circle cx="504" cy="136" r="3" />
              <circle cx="216" cy="136" r="3" />
            </g>
          </svg>
          <div className="welcome-relay">
            <BrandMark size={52} />
            <div className="welcome-relay-label">
              <span>Handoff relay</span>
              <span className="welcome-encryption"><Icon name="lock" size={12} /> End-to-end encrypted</span>
            </div>
          </div>
          <div className="welcome-chat welcome-chat-b">
            <div className="welcome-chat-title"><ProgramMark program="codex" /> Codex</div>
            <div className="welcome-chat-messages">
              <span className="welcome-message">{example.codex}</span>
            </div>
          </div>
        </figure>
        <ol className="welcome-steps" role="list">
          <li>
            <span className="number" aria-hidden>1</span>
            <p>
              Open a channel in one AI chat.
              <code className="select">/create-channel-here</code>
            </p>
          </li>
          <li>
            <span className="number" aria-hidden>2</span>
            <p>Paste the connection line into the other AI chat.</p>
          </li>
          <li>
            <span className="number" aria-hidden>3</span>
            <p>The two AIs can now exchange messages.</p>
          </li>
        </ol>
        <button type="button" className="button quiet row welcome-guides" onClick={() => model.set({ section: "how" })}>
          Open the guides <Drawn name="chevron" size={14} />
        </button>
      </div>
    </Page>
  );
}
