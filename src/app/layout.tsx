import type { Metadata, Viewport } from "next";
import { Barlow, Barlow_Condensed, JetBrains_Mono } from "next/font/google";
import { AppBar } from "@/components/AppBar";
import { NoPasswordBanner } from "@/components/NoPasswordBanner";
import { SafetyBanner } from "@/components/SafetyBanner";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  // Each page names itself; the browser tab reads "Keys · Nocturne Controller Lite".
  // An agent's page names its agent from the page itself, as it switches agents in place (AgentDesk).
  title: { default: "Nocturne Controller Lite", template: "%s · Nocturne Controller Lite" },
  description: "A plain dashboard and control surface for your own Midnight City agents.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f4f6" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1216" },
  ],
};

// Self-hosted by next/font, so no page asks Google for them. Barlow is
// highway-sign lettering: the condensed cut sets titles, tabs and buttons.
const barlow = Barlow({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-barlow" });
const barlowCondensed = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-barlow-condensed",
});
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains-mono" });

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The head script sets data-theme before React hydrates, so the attribute
    // legitimately differs from the server's HTML.
    <html
      lang="en"
      className={`${barlow.variable} ${barlowCondensed.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Per the Next "preventing flash" guide: a real script on the server,
            inert text on the client, so React does not warn about rendering a
            script it would never run. The DOM from the server wins. */}
        <script
          type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }}
        />
      </head>
      <body className="min-h-dvh bg-paper text-ink antialiased">
        <NoPasswordBanner />
        <AppBar />
        <SafetyBanner />
        {children}
      </body>
    </html>
  );
}
