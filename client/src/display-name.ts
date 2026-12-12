/** Ignore names which would leave an empty heading, including the blank Braille cell. */
export function displayName(value: string | null | undefined): string | null {
  return value && /[^\s\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]/u.test(value) ? value.trim() : null;
}
