import { Drawn, Icon, Page, useModel } from "./ui.tsx";
import "./welcome.css";

export function Welcome() {
  const { model } = useModel();
  return (
    <Page title="Welcome">
      <div className="welcome">
        <p className="welcome-lead">Your AIs can talk, even on different computers.</p>
        <ol className="welcome-steps" role="list">
          <li>
            <div className="welcome-illustration" aria-hidden>
              <span className="welcome-chat">
                <Icon name="conversations" size={22} />
                <span className="welcome-input"><Icon name="plus" size={16} /></span>
              </span>
            </div>
            <p className="welcome-instruction">
              <span aria-hidden>1</span>
              <span>
                Open a channel in one AI chat.
                <code className="select">/create-channel-here</code>
              </span>
            </p>
          </li>
          <li>
            <div className="welcome-illustration" aria-hidden>
              <span className="welcome-chat">
                <Icon name="conversations" size={22} />
                <span className="welcome-input"><Icon name="link" size={16} /></span>
              </span>
              <span className="welcome-copy"><Icon name="copy" size={22} /></span>
            </div>
            <p className="welcome-instruction">
              <span aria-hidden>2</span>
              <span>Paste the connection line into the other AI chat.</span>
            </p>
          </li>
          <li>
            <div className="welcome-illustration" aria-hidden>
              <span className="welcome-bubble"><Icon name="conversations" size={22} /></span>
              <Drawn name="arrows" size={34} />
              <span className="welcome-bubble"><Icon name="conversations" size={22} /></span>
            </div>
            <p className="welcome-instruction">
              <span aria-hidden>3</span>
              <span>The two AIs can now exchange messages.</span>
            </p>
          </li>
        </ol>
        <button type="button" className="button quiet row welcome-guides" onClick={() => model.set({ section: "how" })}>
          Open the guides <Drawn name="chevron" size={14} />
        </button>
      </div>
    </Page>
  );
}
