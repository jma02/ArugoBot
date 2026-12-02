export function isDiv3Or4ContestName(name: string | undefined): boolean {
  return name !== undefined && /\bdiv(?:ision)?\.?\s*[34]\b/i.test(name);
}
