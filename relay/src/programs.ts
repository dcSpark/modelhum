interface Row {
  id: string;
  name: string;
  knowsItself: boolean;
  gets: "plugin" | "skills" | "nothing";
}

export const LOCAL_PROGRAMS = [
  { id: "claude", name: "Claude Code", knowsItself: true, gets: "plugin" },
  { id: "codex", name: "Codex", knowsItself: true, gets: "plugin" },
  { id: "gemini", name: "Gemini CLI", knowsItself: true, gets: "nothing" },
  { id: "grok", name: "Grok", knowsItself: false, gets: "skills" },
  { id: "muse", name: "Muse", knowsItself: false, gets: "skills" },
  { id: "openclaw", name: "OpenClaw", knowsItself: true, gets: "skills" },
  { id: "hermes", name: "Hermes", knowsItself: false, gets: "skills" },
  { id: "antigravity", name: "Antigravity", knowsItself: false, gets: "skills" },
] as const satisfies readonly Row[];

type LocalProgram = (typeof LOCAL_PROGRAMS)[number];

export type ProgramThatKnowsItself = Extract<LocalProgram, { knowsItself: true }>["id"];
export type ProgramThatGets<What extends Row["gets"]> = Extract<LocalProgram, { gets: What }>["id"];

export const EQUIPPED_PROGRAMS = LOCAL_PROGRAMS.filter((program) => program.gets !== "nothing");
