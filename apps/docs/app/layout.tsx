import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Provider } from "@/components/provider";
import { docsOrigin } from "@/lib/paths";
import "./global.css";

export const metadata: Metadata = {
  metadataBase: new URL(docsOrigin),
  title: { template: "%s · shhh docs", default: "shhh docs" },
  description: "shhh: private trading on Solana. Perps on Phoenix, prediction markets on World.",
  referrer: "no-referrer",
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
