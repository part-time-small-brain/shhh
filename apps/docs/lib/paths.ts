export const basePath = "/docs";

export function docsUrl(path: string): string {
  return `${basePath}${path}`;
}

export function pageUrl(path: string): string {
  return docsUrl(path.replace(/\/?(?=#|$)/, "/"));
}

export function markdownSlug(slugs: string[]): string[] {
  return [...slugs, "content.md"];
}

export function markdownUrl(slugs: string[]): string {
  return docsUrl(`/llms.mdx/${markdownSlug(slugs).join("/")}`);
}
