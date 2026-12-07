import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

export const sourceUrl = "https://github.com/part-time-small-brain/shhh";

function Wordmark() {
  return (
    <span className="wordmark">
      <svg width={24} height={24} viewBox="0 0 40 40" aria-hidden="true">
        <rect width="40" height="40" rx="11" fill="var(--brand)" />
        <path d="M26 14.5C24.5 12.9 22.4 12 20 12c-3.3 0-6 1.8-6 4.5 0 6 12 3 12 9 0 2.7-2.7 4.5-6 4.5-2.4 0-4.5-.9-6-2.5" stroke="#fff" strokeWidth="3.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      shhh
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
        <a href="https://app.shhh.markets/" className="open-app">
          Open app
        </a>
      ),
    },
  ],
};
