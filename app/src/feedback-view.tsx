import type { FeedbackForm } from "./model.ts";
import { Sheet, useModel } from "./ui.tsx";

/** The button that opens the feedback form after `lead`, or, in an app that has no address to send it to, what the person can do instead. */
export function FeedbackOffer({ title, lead }: { title?: string; lead: string }) {
  const { model } = useModel();
  const canSend = model.launch.canSendFeedback;
  return (
    <div className="row" style={{ gap: 12 }}>
      <div className="column fill" style={{ gap: 2 }}>
        {title && <span className="label">{title}</span>}
        <span className="secondary">{canSend ? lead : "This Modelhum app cannot send feedback. To write to the makers of Modelhum, send an email to contact@shinkai.com."}</span>
      </div>
      {canSend && (
        <button type="button" className="button quiet" onClick={() => model.openFeedback()}>
          Send feedback
        </button>
      )}
    </div>
  );
}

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
        <h2 className="display sheet-title">
          Send feedback
        </h2>
        <p className="good" style={{ margin: 0 }}>
          Your message was sent to the makers of Modelhum. Thank you.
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
      <h2 className="display sheet-title">
        Send feedback
      </h2>
      <p className="secondary" style={{ margin: 0 }}>
        Modelhum sends your message to its makers. It also sends the version of Modelhum and of your operating system.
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
