import { homedir, userInfo } from "node:os";
import { join } from "node:path";

/** Where a Mac's apps are. /Applications is the Mac's own, so a home that is not this user's, as a test makes, has only its own folder. */
export function macAppFolders(): string[] {
  const own = join(homedir(), "Applications");
  return homedir() === userInfo().homedir ? ["/Applications", own] : [own];
}
