// The sign-in screen. It is the app's own, in the app's look. Clerk does the work underneath
// (signin.ts): it sends the person to Google, GitHub or Discord, emails them a code, or takes
// their passkey, and tells the app when they are signed in.
//
// A service's own sign-in page always opens in the person's browser, never inside the app. No
// app is allowed to collect a Google or GitHub password in its own fields.

import { useState } from "react";
import type { IconName } from "./icons.ts";
import type { CodeStep, Provider } from "./signin.ts";
import { BrandMark, Icon, Sheet, Spinner, useModel } from "./ui.tsx";

export function SignInSheet() {
  const { model } = useModel();
  const clerk = model.clerk;
  const [step, setStep] = useState<CodeStep | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  /** The service whose page is open in the browser, while the app waits for the person to come back. */
  const [away, setAway] = useState<Provider | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => model.set({ signingIn: false });

  const work = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (failed) {
      setProblem(failed instanceof Error ? failed.message : String(failed));
    }
    setBusy(false);
  };

  /** Google, GitHub or Discord. The service signs the person in, in their browser, and Clerk makes their account here if they have none. */
  const withProvider = (provider: Provider) =>
    work(async () => {
      await clerk!.withProvider(provider.id);
      setAway(provider);
    });

  /** A code by email. Someone without an account gets one, and the code verifies their address. */
  const sendCode = () =>
    work(async () => {
      setStep(await clerk!.sendCode(email.trim()));
    });

  const verify = () =>
    work(async () => {
      // Signed in: the app hears that from the sign-in service and closes this screen.
      if (!(await clerk!.verify(step!, code.trim()))) setProblem("The sign-in needs a step that this screen does not offer. Use another email, or go back and sign in with a service.");
    });

  const providers = clerk?.providers() ?? [];
  const passkey = model.launch.canUsePasskeys && clerk?.offersPasskey() === true;
  return (
    <Sheet
      width={400}
      className="sign-in"
      close={busy ? undefined : close}
      buttons={
        <>
          <button type="button" className="plain" disabled={busy} onClick={close}>
            Cancel
          </button>
          <span className="spacer" />
          {busy && <Spinner />}
        </>
      }
    >
      <div className="column" style={{ gap: 10, alignItems: "center", textAlign: "center", paddingTop: 6 }}>
        <BrandMark size={40} />
        <h2 className="display" style={{ fontSize: 20 }}>
          Sign in to Modelhum
        </h2>
        <span className="secondary">{away ? `Finish signing in with ${away.name} in your browser. This screen closes when you are back.` : step ? `Enter the code that was sent to ${email.trim()}.` : "Your email is how your contacts know it is you."}</span>
      </div>

      {clerk === null ? (
        <span className="warn" style={{ textAlign: "center" }}>
          {model.state.signInRefused ?? "This relay has no sign-in."}
        </span>
      ) : away ? (
        <button type="button" className="plain" style={{ alignSelf: "center" }} disabled={busy} onClick={() => setAway(null)}>
          Sign in another way
        </button>
      ) : step ? (
        <div className="column" style={{ gap: 10 }}>
          <input className="field" style={{ padding: 10 }} autoFocus inputMode="numeric" placeholder="6-digit code" value={code} disabled={busy} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => event.key === "Enter" && void verify()} />
          <button type="button" className="button wide" disabled={busy || code.trim().length < 6} onClick={() => void verify()}>
            Verify
          </button>
          <button
            type="button"
            className="plain"
            disabled={busy}
            onClick={() => {
              setStep(null);
              setCode("");
              setProblem(null);
            }}
          >
            Use another email
          </button>
        </div>
      ) : (
        <>
          {(providers.length > 0 || passkey) && (
            <div className="column" style={{ gap: 10 }}>
              {passkey && (
                <button type="button" className="service" disabled={busy} onClick={() => void work(async () => void (await clerk.withPasskey()))}>
                  <Icon name="lock" />
                  Sign in with a passkey
                </button>
              )}
              {providers.map((provider) => (
                <button type="button" className="service" key={provider.id} disabled={busy} onClick={() => void withProvider(provider)}>
                  <Icon name={provider.id as IconName} />
                  Continue with {provider.name}
                </button>
              ))}
            </div>
          )}
          {(providers.length > 0 || passkey) && <div className="or">or</div>}
          <div className="column" style={{ gap: 10 }}>
            <input className="field" style={{ padding: 10 }} type="email" placeholder="Your work email" autoFocus value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} onKeyDown={(event) => event.key === "Enter" && email.includes("@") && void sendCode()} />
            <button type="button" className="button wide" disabled={busy || !email.includes("@")} onClick={() => void sendCode()}>
              Email me a code
            </button>
          </div>
        </>
      )}

      {problem !== null && (
        <span className="bad select" style={{ fontSize: 12, textAlign: "center" }}>
          {problem}
        </span>
      )}
    </Sheet>
  );
}

/** In Settings, for a person who is signed in: makes a passkey, which signs them in the next time. */
export function AddPasskey() {
  const { model } = useModel();
  const clerk = model.clerk;
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!model.launch.canUsePasskeys || !clerk?.signedIn || !clerk.offersPasskey()) return null;

  const add = async () => {
    setBusy(true);
    setAdded(false);
    setProblem(null);
    try {
      setAdded(await clerk.addPasskey());
    } catch (failed) {
      setProblem(failed instanceof Error ? failed.message : String(failed));
    }
    setBusy(false);
  };

  return (
    <div className="row">
      <button type="button" className="button quiet" disabled={busy} onClick={() => void add()}>
        Add a passkey
      </button>
      {busy && <Spinner />}
      {added && <span className="secondary">Passkey added.</span>}
      {problem !== null && <span className="bad select">{problem}</span>}
    </div>
  );
}
