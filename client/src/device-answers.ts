/** What an update that another computer was asked for did there, by the status in its answer. */
export const UPDATE_ANSWERS = {
  started: "The update check started.\nCheck the version again in a minute.",
  running: "An update check is in progress.",
  recent: "The last update check started less than a minute ago.",
  disabled: "Automatic updates are off on that computer.",
  failed: "The update check could not start.",
};

/** What a computer answered to a device command, for the person. The app and the client can be of different versions, so the status can be unknown here. */
export function deviceAnswer(device: string, version: string, status: string): string {
  const message = Object.entries(UPDATE_ANSWERS).find(([name]) => name === status)?.[1];
  return [`${device} reported Modelhum ${version}.`, message].filter(Boolean).join("\n");
}
