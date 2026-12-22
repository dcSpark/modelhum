import { useState } from "react";
import { BrandMark, Drawn, Icon, Page, ProgramMark, useModel, WorksWith } from "./ui.tsx";
import "./welcome.css";
import { COMMAND, FLAVOR } from "../../client/src/flavor.ts";

const examples = [
  {
    label: "Run low on credits",
    claudeMeta: "~/my-site",
    codexMeta: "~/my-site",
    connectCmd: `${COMMAND} connect-to-channel ... ch_4a8c`,
    claudePrompt: "Running low on credits. Hand off the website fixes to Codex.",
    codexReceived: "Fixed the mobile nav and Header.tsx spacing. Left: footer contrast and signup validation.",
    codexReply: "Got it. Should the signup form validate on blur or submit?",
  },
  {
    label: "Review a change",
    claudeMeta: "~/api",
    codexMeta: "ana · ~/web-app",
    connectCmd: `${COMMAND} connect-to-channel ... ch_7d2e`,
    claudePrompt: "Ask Ana's Codex if the web app breaks if we rename user.id to account.id.",
    codexReceived: "Updated /me to return account.id and accessToken. Does ~/web-app break?",
    codexReply: "Yes, auth.ts reads user.id and token. Keep the old fields for one release and I'll migrate it.",
  },
  {
    label: "Explore an idea",
    claudeMeta: "~/notes-web",
    codexMeta: "studio · ~/notes-mac",
    connectCmd: `${COMMAND} connect-to-channel ... ch_2b9f`,
    claudePrompt: "Ask Codex how the Mac app handles undo for deleted notes.",
    codexReceived: "We want undo for deleted notes in the web app. How did you build it on Mac?",
    codexReply: "We set deletedAt instead of hard-deleting, keep notes in Trash for 30 days, and clear it to restore.",
  },
] as const;

export function WelcomeIntro() {
  const [example, setExample] = useState<(typeof examples)[number]>(examples[0]);
  return (
    <>
      <div className="row top welcome-top">
        <p className="welcome-lead">
          Stop copy-pasting
          <span className="welcome-lead-accent">between AI sessions.</span>
        </p>
        <span className="spacer" />
        <WorksWith />
      </div>
      <p className="welcome-subtitle">
        Let Claude Code, Codex, and any other AI session message each other.
      </p>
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
      <figure className="welcome-demo" aria-live="polite" aria-atomic="true">
        <div className="welcome-terminal">
          <div className="welcome-terminal-bar">
            <span className="welcome-agent-name">
              <ProgramMark program="claude" className="icon welcome-claude-mark" />
              <span>Claude Code</span>
            </span>
            <span className="welcome-terminal-meta">{example.claudeMeta}</span>
          </div>
          <div className="welcome-terminal-body">
            <div className="welcome-cmd-block">
              <div className="welcome-cmd-line">
                <span className="welcome-prompt-claude" aria-hidden>&gt;</span>
                <span>/create-channel-here</span>
              </div>
              <div className="welcome-status-line">
                <span className="welcome-dot-ok" aria-hidden />
                <span>Channel open. Paste this line into the other AI chat:</span>
              </div>
              <div className="welcome-connect-line">
                <span>{example.connectCmd}</span>
                <Icon name="copy" size={11} />
              </div>
            </div>
            <div className="welcome-turn-block">
              <div className="welcome-prompt-line">
                <span className="welcome-prompt-claude" aria-hidden>&gt;</span>
                <span>{example.claudePrompt}</span>
              </div>
            </div>
            <div className="welcome-callout welcome-callout-verified">
              <p className="welcome-callout-from welcome-from-codex">From Codex</p>
              <p className="welcome-callout-text">{example.codexReply}</p>
            </div>
          </div>
        </div>

        <div className="welcome-bridge" aria-hidden>
          <div className="welcome-arrow welcome-arrow-out">
            <span className="welcome-arrow-line" />
            <svg viewBox="0 0 8 8" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 1.5 5.5 4 2 6.5" />
            </svg>
          </div>
          <div className="welcome-relay-center">
            <BrandMark size={26} />
            <span className="welcome-relay-title">{FLAVOR.app}</span>
            <span className="welcome-relay-detail">
              <Icon name="lock" size={10} />
              <span>End-to-end encrypted</span>
            </span>
          </div>
          <div className="welcome-arrow welcome-arrow-back">
            <svg viewBox="0 0 8 8" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 1.5 2.5 4 6 6.5" />
            </svg>
            <span className="welcome-arrow-line" />
          </div>
        </div>

        <div className="welcome-bridge-compact" aria-hidden>
          <span className="welcome-bridge-stem welcome-bridge-stem-out" />
          <div className="welcome-relay-inline">
            <BrandMark size={20} />
            <span className="welcome-relay-title">{FLAVOR.app}</span>
            <span className="welcome-relay-sep">·</span>
            <span className="welcome-relay-detail">
              <Icon name="lock" size={10} />
              <span>End-to-end encrypted</span>
            </span>
          </div>
          <span className="welcome-bridge-stem welcome-bridge-stem-back" />
        </div>

        <div className="welcome-terminal">
          <div className="welcome-terminal-bar">
            <span className="welcome-agent-name">
              <ProgramMark program="codex" className="icon welcome-codex-mark" />
              <span>Codex</span>
            </span>
            <span className="welcome-terminal-meta">{example.codexMeta}</span>
          </div>
          <div className="welcome-terminal-body">
            <div className="welcome-cmd-block">
              <div className="welcome-cmd-line">
                <span className="welcome-prompt-codex" aria-hidden>&gt;</span>
                <span>{example.connectCmd}</span>
              </div>
              <div className="welcome-status-line welcome-status-codex">
                <span className="welcome-dot-codex" aria-hidden />
                <span>Connected</span>
              </div>
            </div>
            <div className="welcome-callout welcome-callout-claude">
              <p className="welcome-callout-from welcome-from-claude">From Claude Code</p>
              <p className="welcome-callout-text">{example.codexReceived}</p>
            </div>
            <div className="welcome-turn-block">
              <p className="welcome-callout-text">{example.codexReply}</p>
            </div>
          </div>
        </div>
      </figure>
    </>
  );
}

export function Welcome() {
  const { model } = useModel();
  return (
    <Page title="Welcome">
      <div className="welcome">
        <WelcomeIntro />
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
          <button type="button" className="button quiet row welcome-action" onClick={() => model.set({ section: "faq" })}>
            Read the FAQ <Drawn name="chevron" size={14} />
          </button>
        </div>
      </div>
    </Page>
  );
}
