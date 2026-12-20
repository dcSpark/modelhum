export const CLOUD_PROGRAMS = {
  "chatgpt-work": "ChatGPT Work",
  "grok-bot": "Grok Bot",
  "claude-web": "Claude web",
};

export const cloudProgram = (program: string | null) => program !== null && Object.hasOwn(CLOUD_PROGRAMS, program);
