import { flattenTree } from "fumadocs-core/page-tree";
import { docsOrigin, markdownUrl, pageUrl } from "./paths";
import { source } from "./source";

type Page = NonNullable<ReturnType<typeof source.getPage>>;

function absolute(href: string, page: Page): string {
  if (/^[a-z]+:/i.test(href)) return href;
  return pageUrl(href.startsWith("#") ? `${page.url}${href}` : source.resolveHref(href, page));
}

export async function pageMarkdown(page: Page): Promise<string> {
  const body = (await page.data.getText("processed"))
    .replace(/\]\(([^)\s]+)\)/g, (_, href: string) => `](${absolute(href, page)})`)
    .replace(/href="([^"]+)"/g, (_, href: string) => `href="${absolute(href, page)}"`);
  return `# ${page.data.title} (${pageUrl(page.url)})\n\n${body}`;
}

export function index(): string {
  const pages = flattenTree(source.getPageTree().children).flatMap((node) => source.getNodePage(node) ?? []);
  const lines = pages.map((page) => `- [${page.data.title}](${docsOrigin}${markdownUrl(page.slugs)}): ${page.data.description ?? ""}`);
  return `# shhh\n\n> Private trading on Solana: fund a private account through a privacy rail, then trade perps on Phoenix and prediction markets on World without tying the trades to your wallet.\n\n${lines.join("\n")}\n`;
}

export async function full(): Promise<string> {
  const pages = await Promise.all(source.getPages().map(pageMarkdown));
  return pages.join("\n\n");
}
