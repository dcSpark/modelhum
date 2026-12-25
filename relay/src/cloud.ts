export const CLOUD_PROGRAMS = {
  "chatgpt-work": "ChatGPT Work",
  "grok-bot": "Grok Bot",
  "claude-web": "Claude web",
};

export type CloudProgram = keyof typeof CLOUD_PROGRAMS;

export const isCloudProgram = (program: string | null): program is CloudProgram => program !== null && Object.hasOwn(CLOUD_PROGRAMS, program);

/**
 * The program of a device in the cloud, by its name. Each cloud launcher names its device after its
 * program, and setup adds a number to a name that is taken. A person can rename any device, so
 * this decides only what to show.
 */
export function cloudDevice(device: string): CloudProgram | null {
  const name = device.replace(/-\d+$/, "");
  return isCloudProgram(name) ? name : null;
}
