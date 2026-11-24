// Bun builds a file imported `with { type: "text" }` into the app as a string of its text.
declare module "*.md" {
  const text: string;
  export default text;
}
