import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/dm-sans";
import "./globals.css";

export const metadata: Metadata = {
  title: "Twiggy Genie",
  description: "Conversational food ordering",
  icons: { icon: "/genie.webp" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Dark Reader adds data-darkreader-mode and data-darkreader-scheme before hydration.
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
