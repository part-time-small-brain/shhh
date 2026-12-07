import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

export const sourceUrl = "https://github.com/part-time-small-brain/nameless";

function Wordmark() {
  return (
    <span className="wordmark">
      <svg width={24} height={24} viewBox="0 0 40 40" aria-hidden="true">
        <rect width="40" height="40" rx="11" fill="var(--brand)" />
        <path d="M13 27V13l14 14V13" stroke="#fff" strokeWidth="3.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      nameless
    </span>
  );
}

export const baseOptions: BaseLayoutProps = {
  nav: { title: <Wordmark /> },
  githubUrl: sourceUrl,
  themeSwitch: { mode: "light-dark-system" },
  links: [
    {
      type: "custom",
      children: (
        <a href="/app/" className="open-app">
          Open app
        </a>
      ),
    },
  ],
};
