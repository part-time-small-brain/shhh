import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

export const sourceUrl = "https://github.com/part-time-small-brain/shhh";

export const baseOptions: BaseLayoutProps = {
  nav: { title: <span className="wordmark">shhh.markets</span> },
  githubUrl: sourceUrl,
  themeSwitch: { mode: "light-dark" },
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
