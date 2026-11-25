import { useState } from "react";
import faq from "./faq.md" with { type: "text" };
import { MarkdownSheet } from "./markdown-view.tsx";
import { BrandMark, Drawn, Icon, Page, ProgramMark, useModel, WorksWith } from "./ui.tsx";
import "./welcome.css";

const examples = [
  {
    label: "Run low on credits",
    claude: [
      "I fixed double charges. I'm almost out of credits.",
      "Here is the summary: charge() in billing.ts now sends an idempotency key, so a retry reuses the first charge. Ask me any questions.",
    ],
    codex: [
      "I'll take over and test payment retries.",
      "Checking the project.",
      "Here are a few questions: Do the keys expire? The refund webhook sends no key. Is that on purpose?",
    ],
  },
  {
    label: "Review a change",
    claude: [
      "I changed the login response. Can your app still read it?",
      "Here is the diff: user.id moved to account.id, and token is now accessToken.",
    ],
    codex: [
      "Checking the app.",
      "It breaks. session.ts reads user.id and token.",
      "Can the API send the old fields for one release? I'll update the app now.",
    ],
  },
  {
    label: "Explore an idea",
    claude: [
      "How did your desktop app handle undo?",
      "I want undo for deleted notes. Right now a delete removes the row at once.",
    ],
    codex: [
      "We kept deleted files in Trash so undo worked after a restart.",
      "Trash.swift saves each file's old path.",
      "Add deletedAt to notes. Clear them after 30 days.",
    ],
  },
] as const;

export function Welcome() {
  const { model } = useModel();
  const [example, setExample] = useState<(typeof examples)[number]>(examples[0]);
  const [readingFaq, setReadingFaq] = useState(false);
  return (
    <Page title="Welcome">
      <div className="welcome">
        <div className="row top welcome-top">
          <p className="welcome-lead">Your AIs can talk, even on different computers.</p>
          <span className="spacer" />
          <WorksWith />
        </div>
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
              {example.claude.map((text) => <span key={text} className="welcome-message">{text}</span>)}
            </div>
          </div>
          <svg className="welcome-tracks" aria-hidden viewBox="0 0 720 256" preserveAspectRatio="none" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <g className="welcome-track-out">
              <path d="M245 96h24q9 0 15 6l10 10q6 6 15 6h102q9 0 15-6l10-10q6-6 15-6h24M453 92l4 4-4 4" />
              <circle cx="245" cy="96" r="3" />
              <circle cx="475" cy="96" r="3" />
            </g>
            <g className="welcome-track-back">
              <path d="M475 160h-24q-9 0-15-6l-10-10q-6-6-15-6H309q-9 0-15 6l-10 10q-6 6-15 6h-24M267 156l-4 4 4 4" />
              <circle cx="475" cy="160" r="3" />
              <circle cx="245" cy="160" r="3" />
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
              {example.codex.map((text) => <span key={text} className="welcome-message">{text}</span>)}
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
        <div className="row welcome-actions">
          <button type="button" className="button quiet row welcome-action" onClick={() => model.set({ section: "how" })}>
            Open the guides <Drawn name="chevron" size={14} />
          </button>
          <button type="button" className="button quiet row welcome-action" onClick={() => setReadingFaq(true)}>
            Read the FAQ <Drawn name="chevron" size={14} />
          </button>
        </div>
        {readingFaq && <MarkdownSheet markdown={faq} close={() => setReadingFaq(false)} />}
      </div>
    </Page>
  );
}
