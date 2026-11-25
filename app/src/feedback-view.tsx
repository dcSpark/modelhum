import type { FeedbackForm } from "./model.ts";
import { Sheet, useModel } from "./ui.tsx";

/** The button that opens the feedback form after `lead`, or, in an app that has no address to send it to, what the person can do instead. */
export function FeedbackOffer({ lead }: { lead: string }) {
  const { model } = useModel();
  if (!model.launch.canSendFeedback) return <span className="secondary">This Handoff app cannot send feedback. To write to the makers of Handoff, send an email to contact@shinkai.com.</span>;
  return (
    <div className="row" style={{ gap: 12 }}>
      <span className="secondary fill">{lead}</span>
      <button type="button" className="button quiet" onClick={() => model.openFeedback()}>
        Send feedback…
      </button>
    </div>
  );
}

/** The feedback form, which Settings and the end of the FAQ open. */
export function FeedbackSheet({ form }: { form: FeedbackForm }) {
  const { model } = useModel();
  const close = () => model.set({ feedback: null });
  const type = (typed: Partial<Pick<FeedbackForm, "message" | "email">>) => model.set({ feedback: { ...form, ...typed } });
  const { stage } = form;
  const sending = stage.kind === "sending";
  if (stage.kind === "sent") {
    return (
      <Sheet
        width={480}
        close={close}
        buttons={
          <button type="button" className="button" autoFocus onClick={close}>
            Done
          </button>
        }
      >
        <h2 className="display" style={{ fontSize: 16 }}>
          Send feedback
        </h2>
        <p className="good" style={{ margin: 0 }}>
          Your message was sent to the makers of Handoff. Thank you.
        </p>
      </Sheet>
    );
  }
  return (
    <Sheet
      width={520}
      close={close}
      buttons={
        <>
          <button type="button" className="button quiet" onClick={close}>
            Cancel
          </button>
          <button type="button" className="button" disabled={sending || form.message.trim() === ""} onClick={() => void model.sendFeedback()}>
            {sending ? "Sending…" : "Send"}
          </button>
        </>
      }
    >
      <h2 className="display" style={{ fontSize: 16 }}>
        Send feedback
      </h2>
      <p className="secondary" style={{ margin: 0 }}>
        Handoff sends your message to its makers through Sentry, in the United States, also when analytics is off. With your message, it sends the version of Handoff and the name and version of your operating system.
      </p>
      <textarea
        className="field"
        aria-label="Message"
        rows={7}
        style={{ resize: "vertical", flex: "none" }}
        autoFocus
        placeholder="What happened, or what is your idea?"
        value={form.message}
        disabled={sending}
        onChange={(event) => type({ message: event.target.value })}
      />
      <input className="field" aria-label="Email address" type="email" style={{ flex: "none" }} placeholder="Your email address, if you want a reply" value={form.email} disabled={sending} onChange={(event) => type({ email: event.target.value })} />
      {stage.kind === "failed" && (
        <p className="warn select" style={{ margin: 0 }}>
          Your message was not sent. {stage.why}
        </p>
      )}
    </Sheet>
  );
}
