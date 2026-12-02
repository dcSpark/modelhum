import { useState } from "react";
import { BrandMark, Drawn, Icon, Page, ProgramMark, useModel, WorksWith } from "./ui.tsx";
import "./welcome.css";

const examples = [
  {
    label: "Run low on credits",
    claudeHost: "macbook",
    claudePath: "~/my-site",
    codexHost: "macbook",
    codexPath: "~/my-site",
    connectCmd: "modelhum connect-to-channel you/macbook/claude ch_4a8c",
    claudePrompt: "I'm almost out of credits. Hand off the website fixes to Codex so it can finish.",
    codexReceived: "Fixed the mobile nav and hero spacing in Header.tsx. Left to do: footer contrast and signup form validation.",
    codexReply: "Taking over now. Quick question: should the signup form validate on blur or on submit?",
  },
  {
    label: "Review a change",
    claudeHost: "macbook",
    claudePath: "~/api",
    codexHost: "ana-mbp",
    codexPath: "~/web-app",
    connectCmd: "modelhum connect-to-channel you/macbook/claude ch_7d2e",
    claudePrompt: "Ask Ana's Codex if the web app still works after renaming user.id to account.id.",
    codexReceived: "I updated /me to return account.id and accessToken. Does ~/web-app still work?",
    codexReply: "auth.ts still reads user.id and token. Keep the old fields for one release and I'll update it now.",
  },
  {
    label: "Explore an idea",
    claudeHost: "macbook",
    claudePath: "~/notes-web",
    codexHost: "studio",
    codexPath: "~/notes-mac",
    connectCmd: "modelhum connect-to-channel you/macbook/claude ch_2b9f",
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
        <div className="welcome-session-col">
          <p className="welcome-session-label">Session 1, already open in Claude Code</p>
          <div className="welcome-terminal">
            <div className="welcome-terminal-bar">
              <div className="welcome-terminal-left">
                <span className="welcome-dots" aria-hidden>
                  <span />
                  <span />
                  <span />
                </span>
                <span className="welcome-bar-sep" aria-hidden />
                <span className="welcome-agent-name">
                  <ProgramMark program="claude" className="icon welcome-claude-mark" />
                  <span>Claude Code</span>
                </span>
              </div>
              <span className="welcome-terminal-meta">{example.claudeHost} · {example.claudePath}</span>
            </div>
            <div className="welcome-terminal-body">
              <div className="welcome-cmd-block">
                <div className="welcome-cmd-line">
                  <span className="welcome-prompt-claude" aria-hidden>&gt;</span>
                  <span>/create-channel-here</span>
                </div>
                <div className="welcome-status-line">
                  <span className="welcome-dot-ok" aria-hidden />
                  <span>Channel open. Copy the connect line.</span>
                </div>
              </div>
              <div className="welcome-turn-block">
                <div className="welcome-prompt-line">
                  <span className="welcome-prompt-claude" aria-hidden>&gt;</span>
                  <span>{example.claudePrompt}</span>
                </div>
                <div className="welcome-sent-meta welcome-sent-claude">
                  <Icon name="lock" size={11} />
                  <span>Sent encrypted</span>
                </div>
              </div>
              <div className="welcome-reply-card welcome-reply-verified">
                <p className="welcome-reply-from welcome-from-codex">From Codex</p>
                <p className="welcome-reply-text">{example.codexReply}</p>
              </div>
            </div>
          </div>
        </div>

        <div className="welcome-bridge" aria-hidden>
          <div className="welcome-lane welcome-lane-out">
            <div className="welcome-lane-track">
              <span className="welcome-lane-line" />
              <svg viewBox="0 0 8 8" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 1.5 5.5 4 2 6.5" />
              </svg>
            </div>
            <span className="welcome-packet welcome-packet-out">
              <Icon name="lock" size={10} />
              <span>Encrypted</span>
            </span>
          </div>
          <div className="welcome-relay-box">
            <BrandMark size={24} />
            <span className="welcome-relay-title">Modelhum</span>
            <span className="welcome-relay-detail">Encrypted relay</span>
          </div>
          <div className="welcome-lane welcome-lane-back">
            <div className="welcome-lane-track">
              <svg viewBox="0 0 8 8" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 1.5 2.5 4 6 6.5" />
              </svg>
              <span className="welcome-lane-line" />
            </div>
            <span className="welcome-packet welcome-packet-back">
              <Icon name="lock" size={10} />
              <span>Encrypted</span>
            </span>
          </div>
        </div>

        <div className="welcome-bridge-compact" aria-hidden>
          <span className="welcome-bridge-stem welcome-bridge-stem-out" />
          <div className="welcome-relay-bar">
            <div className="welcome-relay-bar-left">
              <BrandMark size={20} />
              <div className="welcome-relay-bar-copy">
                <span className="welcome-relay-title">Modelhum</span>
                <span className="welcome-relay-detail">Encrypted relay</span>
              </div>
            </div>
            <span className="welcome-packet welcome-packet-back">
              <Icon name="lock" size={10} />
              <span>Encrypted</span>
            </span>
          </div>
          <span className="welcome-bridge-stem welcome-bridge-stem-back" />
        </div>

        <div className="welcome-session-col">
          <p className="welcome-session-label">Session 2, separate in Codex</p>
          <div className="welcome-terminal">
            <div className="welcome-terminal-bar">
              <div className="welcome-terminal-left">
                <span className="welcome-dots" aria-hidden>
                  <span />
                  <span />
                  <span />
                </span>
                <span className="welcome-bar-sep" aria-hidden />
                <span className="welcome-agent-name">
                  <ProgramMark program="codex" className="icon welcome-codex-mark" />
                  <span>Codex</span>
                </span>
              </div>
              <span className="welcome-terminal-meta">{example.codexHost} · {example.codexPath}</span>
            </div>
            <div className="welcome-terminal-body">
              <div className="welcome-cmd-block">
                <div className="welcome-cmd-line">
                  <span className="welcome-prompt-codex" aria-hidden>&gt;</span>
                  <span>{example.connectCmd}</span>
                </div>
                <div className="welcome-status-line welcome-status-codex">
                  <span className="welcome-dot-codex" aria-hidden />
                  <span>Connected to Claude Code</span>
                </div>
              </div>
              <div className="welcome-reply-card welcome-reply-neutral">
                <p className="welcome-reply-from welcome-from-claude">From Claude Code</p>
                <p className="welcome-reply-text">{example.codexReceived}</p>
              </div>
              <div className="welcome-turn-block">
                <p className="welcome-reply-text">{example.codexReply}</p>
                <div className="welcome-sent-meta welcome-sent-codex">
                  <Icon name="lock" size={11} />
                  <span>Sent encrypted</span>
                </div>
              </div>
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
