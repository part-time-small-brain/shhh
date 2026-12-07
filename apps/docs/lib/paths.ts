export const docsOrigin = "https://docs.shhh.markets";

export function pageUrl(path: string): string {
  return `${docsOrigin}${path.replace(/\/?(?=#|$)/, "/")}`;
}

export function markdownSlug(slugs: string[]): string[] {
  return [...slugs, "content.md"];
}

export function markdownUrl(slugs: string[]): string {
  return `/llms.mdx/${markdownSlug(slugs).join("/")}`;
}
