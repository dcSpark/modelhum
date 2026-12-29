// The person's account at the sign-in service, managed in the app: name, emails, connected
// accounts, password, passkeys, and where they are signed in. Clerk does the work underneath (signin.ts).
// A change that Clerk wants confirmed first asks for a code by email, and then runs again.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { FLAVOR } from "../../client/src/flavor.ts";
import type { IconName } from "./icons.ts";
import { here } from "./model.ts";
import { canRemove, ConfirmFirst, type Account, type Email, type SignedInDevice } from "./signin.ts";
import { Card, Icon, Menu, Page, Pill, Question, Sheet, Spinner, useModel, when } from "./ui.tsx";

const said = (problem: unknown): string => (problem instanceof Error ? problem.message : String(problem));
const day = (at: number): string => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

/** A change that the person confirms first. */
interface Ask {
  title: string;
  text: string;
  confirm: string;
  run: () => Promise<void>;
}

export function AccountPage() {
  const { model, state } = useModel();
  const clerk = model.clerk;
  const signedIn = clerk?.signedIn === true;
  const [account, setAccount] = useState<Account | null>(null);
  const [devices, setDevices] = useState<SignedInDevice[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<Ask | null>(null);
  /** The change that waits for the person to confirm that it is them, and the email that the code went to. */
  const [confirming, setConfirming] = useState<{ address: string; retry: () => Promise<void> } | null>(null);
  const [verifying, setVerifying] = useState<Email | null>(null);
  /** The service whose page is open in the browser, while the app waits for the person to come back. */
  const [away, setAway] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [first, setFirst] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn) model.set({ section: "settings" });
  }, [signedIn, model]);

  const reads = useRef({ started: 0, shown: 0 });
  const load = async () => {
    if (!clerk?.signedIn) return;
    const read = ++reads.current.started;
    const [mine, places] = await Promise.all([clerk.account(), clerk.devices()]);
    if (read < reads.current.shown) return;
    reads.current.shown = read;
    setAccount(mine);
    setDevices(places);
  };

  /** Does a change, then shows the account as Clerk then has it. A change that Clerk wants confirmed runs again, whole, after the code. */
  const work = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await run();
      await load();
    } catch (failed) {
      if (!(failed instanceof ConfirmFirst)) {
        setProblem(said(failed));
        return;
      }
      try {
        setConfirming({ address: await clerk!.startConfirm(), retry: run });
      } catch (notSent) {
        setProblem(said(notSent));
      }
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!clerk) return;
    clerk.connected = () => {
      setAway(null);
      void work(async () => {});
    };
    void work(async () => {});
    return () => {
      clerk.connected = () => {};
    };
  }, [clerk]);

  const loaded = account !== null;
  // The person can change their account in the browser.
  useEffect(() => {
    const cameBack = () => void load().then(() => !loaded && setProblem(null), () => {});
    window.addEventListener("focus", cameBack);
    return () => window.removeEventListener("focus", cameBack);
  }, [clerk, loaded]);

  if (!clerk || !account) {
    return (
      <Page title="Account">
        <Card>
          {problem === null ? (
            <Spinner />
          ) : (
            <div className="row">
              <span className="bad select fill">{problem}</span>
              <button type="button" className="button quiet" disabled={busy} onClick={() => void work(async () => {})}>
                Try again
              </button>
            </div>
          )}
        </Card>
      </Page>
    );
  }

  const offer = clerk.accountOffer();
  const providers = clerk.providers();
  const shownProblem = (inSheet: boolean) => problem !== null && inSheet === (confirming !== null || changingPassword) && <span className="bad select" style={{ fontSize: 12 }}>{problem}</span>;
  const nameChanged = (first !== null && first !== account.firstName) || (last !== null && last !== account.lastName);

  const emailMenu = (email: Email) => [
    ...(!email.verified
      ? [
          {
            title: "Verify",
            run: () =>
              void work(async () => {
                await clerk.sendEmailCode(email.id);
                setVerifying(email);
              }),
          },
        ]
      : []),
    ...(!email.primary
      ? [
          {
            title: "Remove…",
            danger: true,
            run: () =>
              setAsking({
                title: `Remove ${email.address}?`,
                text: "You cannot sign in with this email after you remove it.",
                confirm: "Remove",
                run: () => clerk.removeEmail(email.id),
              }),
          },
        ]
      : []),
  ];

  return (
    <Page title="Account">
      {shownProblem(false) && <Card>{shownProblem(false)}</Card>}

      {(offer.firstName || offer.lastName) && (
        <Card>
          <span className="label">Name</span>
          <div className="row" style={{ gap: 8 }}>
            {offer.firstName && <input className="field fill" aria-label="First name" placeholder="First name" value={first ?? account.firstName} disabled={busy} onChange={(event) => setFirst(event.target.value)} />}
            {offer.lastName && <input className="field fill" aria-label="Last name" placeholder="Last name" value={last ?? account.lastName} disabled={busy} onChange={(event) => setLast(event.target.value)} />}
            <button
              type="button"
              className="button"
              disabled={busy || !nameChanged}
              onClick={() =>
                void work(async () => {
                  await clerk.rename({ ...(offer.firstName ? { first: (first ?? account.firstName).trim() } : {}), ...(offer.lastName ? { last: (last ?? account.lastName).trim() } : {}) });
                  setFirst(null);
                  setLast(null);
                })
              }
            >
              Save
            </button>
          </div>
        </Card>
      )}

      <Card>
        <span className="label">Email addresses</span>
        {account.emails.map((email) => (
          <div className="row" key={email.id}>
            <span className="select cut">{email.address}</span>
            {email.primary && <Pill text="Primary" tone="accent" />}
            {!email.verified && <Pill text="Not verified" tone="warn" />}
            <span className="spacer" />
            {emailMenu(email).length > 0 && <Menu items={emailMenu(email)} />}
          </div>
        ))}
        {verifying !== null ? (
          <div className="column" style={{ gap: 6 }}>
            <span className="secondary">Enter the code that was sent to {verifying.address}.</span>
            <div className="row" style={{ gap: 8 }}>
              <VerifyCode
                busy={busy}
                verify={(code) =>
                  void work(async () => {
                    await clerk.verifyEmail(verifying.id, code);
                    setVerifying(null);
                  })
                }
              />
              <button type="button" className="button quiet" disabled={busy} onClick={() => setVerifying(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          offer.emails && (
            <div className="row" style={{ gap: 8 }}>
              <input className="field fill" type="email" aria-label="Email address" placeholder="Email address" value={newEmail} disabled={busy} onChange={(event) => setNewEmail(event.target.value)} />
              <button
                type="button"
                className="button quiet"
                disabled={busy || !newEmail.includes("@")}
                onClick={() =>
                  void work(async () => {
                    const address = newEmail.trim();
                    const id = await clerk.addEmail(address);
                    setNewEmail("");
                    setVerifying({ id, address, verified: false, primary: false, from: [] });
                  })
                }
              >
                Add
              </button>
            </div>
          )
        )}
      </Card>

      {(providers.length > 0 || account.connections.length > 0) && (
        <Card>
          <span className="label">Connected accounts</span>
          {account.connections.map((connection) => (
            <div className="row" key={connection.id}>
              <Icon name={connection.provider as IconName} />
              <span>{connection.service}</span>
              <span className="secondary select cut">{connection.label}</span>
              {!connection.verified && <Pill text="Not verified" tone="warn" />}
              <span className="spacer" />
              {canRemove(account, offer, connection) && (
                <Menu
                  items={[
                    {
                      title: "Remove…",
                      danger: true,
                      run: () =>
                        setAsking({
                          title: `Remove the ${connection.service} account ${connection.label}?`,
                          text: `You cannot sign in with this ${connection.service} account after you remove it.`,
                          confirm: "Remove",
                          run: () => clerk.removeConnection(connection.id),
                        }),
                    },
                  ]}
                />
              )}
            </div>
          ))}
          {away !== null && <span className="secondary">Finish connecting {away} in your browser.</span>}
          {providers.length > 0 && (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {providers.map((provider) => (
                <button
                  type="button"
                  key={provider.id}
                  className="button quiet row"
                  style={{ gap: 6 }}
                  disabled={busy}
                  onClick={() =>
                    void work(async () => {
                      await clerk.connect(provider.id);
                      setAway(provider.name);
                    })
                  }
                >
                  <Icon name={provider.id as IconName} />
                  Connect {provider.name}
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      {offer.password && (
        <Card>
          <div className="row">
            <span className="label">Password</span>
            <span className="spacer" />
            <button type="button" className="button quiet" disabled={busy} onClick={() => setChangingPassword(true)}>
              {account.hasPassword ? "Change password" : "Set password"}
            </button>
          </div>
        </Card>
      )}

      {model.launch.canUsePasskeys && clerk.offersPasskey() && (
        <Card>
          <span className="label">Passkeys</span>
          {account.passkeys.map((passkey) => (
            <div className="row" key={passkey.id}>
              <div className="column fill" style={{ gap: 2 }}>
                <span className="cut">{passkey.name}</span>
                <span className="tertiary cut" style={{ fontSize: 12 }}>
                  {[`Added ${day(passkey.createdAt)}`, passkey.lastUsedAt === null ? "" : `Last used ${day(passkey.lastUsedAt)}`].filter(Boolean).join(" · ")}
                </span>
              </div>
              <Menu
                items={[
                  {
                    title: "Remove…",
                    danger: true,
                    run: () =>
                      setAsking({
                        title: `Remove the passkey ${passkey.name}?`,
                        text: "You cannot sign in with this passkey after you remove it.",
                        confirm: "Remove",
                        run: () => clerk.removePasskey(passkey.id),
                      }),
                  },
                ]}
              />
            </div>
          ))}
          <button type="button" className="button quiet" style={{ alignSelf: "flex-start" }} disabled={busy} onClick={() => void work(async () => void (await clerk.addPasskey()))}>
            Add a passkey
          </button>
        </Card>
      )}

      <Card>
        <span className="label">Signed-in devices</span>
        {devices.map((device) => (
          <div className="row" key={device.id}>
            <div className="column fill" style={{ gap: 2 }}>
              <span className="cut">{device.here && device.name === "Unknown device" ? FLAVOR.app : device.name}</span>
              <span className="tertiary cut" style={{ fontSize: 12 }}>
                {[device.place, device.lastActive === null ? "" : when(device.lastActive)].filter(Boolean).join(" · ")}
              </span>
            </div>
            {device.here ? (
              <Pill text="This app" tone="good" />
            ) : (
              <button type="button" className="button quiet" disabled={busy} onClick={() => void work(() => clerk.signOutDevice(device.id))}>
                Sign out
              </button>
            )}
          </div>
        ))}
      </Card>

      {model.canDeleteAccount && (
        <Card>
          <div className="row" style={{ gap: 12 }}>
            <span className="label fill">Delete account</span>
            {state.deletingAccount && <Spinner />}
            <button type="button" className="button quiet danger-text" disabled={busy || state.deletingAccount} onClick={() => setDeleting(model.deletionConfirmation)}>
              Delete
            </button>
          </div>
        </Card>
      )}

      {deleting && deleting === model.deletionConfirmation && (
        <Question
          title={`Delete the account for ${state.email}?`}
          text={`This deletes your account, your agents on all computers, your contacts, and your messages on the relay. It also removes your Modelhum keys and conversations from ${here(model.platform)}. You cannot undo this.`}
          confirm={{ title: "Delete account", run: () => void model.deleteAccount(deleting) }}
          danger
          close={() => setDeleting(null)}
        />
      )}

      {asking && <Question title={asking.title} text={asking.text} danger confirm={{ title: asking.confirm, run: () => void work(asking.run) }} close={() => setAsking(null)} />}

      {changingPassword && (
        <PasswordSheet
          hasPassword={account.hasPassword}
          busy={busy}
          problem={shownProblem(true)}
          save={(next, current) =>
            void work(async () => {
              await clerk.setPassword(next, current);
              setChangingPassword(false);
            })
          }
          close={() => {
            setChangingPassword(false);
            setProblem(null);
          }}
        />
      )}

      {confirming && (
        <Sheet
          width={400}
          close={busy ? undefined : () => setConfirming(null)}
          buttons={
            <>
              <button type="button" className="button quiet" disabled={busy} onClick={() => setConfirming(null)}>
                Cancel
              </button>
              <span className="spacer" />
              {busy && <Spinner />}
            </>
          }
        >
          <h2 className="display sheet-title">
            Confirm that it is you
          </h2>
          <span className="secondary">Enter the code that was sent to {confirming.address || "your email"}.</span>
          <div className="row" style={{ gap: 8 }}>
            <VerifyCode
              busy={busy}
              title="Confirm"
              verify={(code) => {
                const retry = confirming.retry;
                setBusy(true);
                setProblem(null);
                clerk
                  .confirm(code)
                  .then(() => {
                    setConfirming(null);
                    return work(retry);
                  })
                  .catch((failed: unknown) => setProblem(said(failed)))
                  .finally(() => setBusy(false));
              }}
            />
          </div>
          {shownProblem(true)}
        </Sheet>
      )}
    </Page>
  );
}

function VerifyCode({ busy, verify, title = "Verify" }: { busy: boolean; verify: (code: string) => void; title?: string }) {
  const [code, setCode] = useState("");
  const ready = !busy && code.trim().length >= 6;
  return (
    <>
      <input className="field fill" autoFocus inputMode="numeric" aria-label="Code" placeholder="6-digit code" value={code} disabled={busy} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => event.key === "Enter" && ready && verify(code.trim())} />
      <button type="button" className="button" disabled={!ready} onClick={() => verify(code.trim())}>
        {title}
      </button>
    </>
  );
}

function PasswordSheet({ hasPassword, busy, problem, save, close }: { hasPassword: boolean; busy: boolean; problem: ReactNode; save: (next: string, current: string | null) => void; close: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const ready = !busy && next !== "" && (!hasPassword || current !== "");
  const go = () => ready && save(next, hasPassword ? current : null);
  return (
    <Sheet
      width={400}
      close={busy ? undefined : close}
      buttons={
        <>
          <button type="button" className="button quiet" disabled={busy} onClick={close}>
            Cancel
          </button>
          <span className="spacer" />
          {busy && <Spinner />}
          <button type="button" className="button" disabled={!ready} onClick={go}>
            Save
          </button>
        </>
      }
    >
      <h2 className="display sheet-title">
        {hasPassword ? "Change password" : "Set password"}
      </h2>
      {hasPassword && <input className="field" type="password" autoComplete="current-password" aria-label="Current password" placeholder="Current password" autoFocus value={current} disabled={busy} onChange={(event) => setCurrent(event.target.value)} />}
      <input className="field" type="password" autoComplete="new-password" aria-label="New password" placeholder="New password" autoFocus={!hasPassword} value={next} disabled={busy} onChange={(event) => setNext(event.target.value)} onKeyDown={(event) => event.key === "Enter" && go()} />
      {problem}
    </Sheet>
  );
}
