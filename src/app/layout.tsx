import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ServiceWorkerRegistration } from "@/service-worker/service-worker-registration";

// Self-hosted: a PWA on a private network may have no route to Google Fonts.
const mono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Warden",
  description: "Controlled access for a more capable world",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Warden",
    statusBarStyle: "black-translucent",
  },
  // Safari ignores the standard `mobile-web-app-capable`; without Apple's spelling,
  // "Add to Home Screen" opens a Safari tab instead of an installed app.
  other: { "apple-mobile-web-app-capable": "yes" },
  // Setting `icons` at all replaces the app/icon.png convention, favicon included.
  icons: {
    icon: [
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/icons/favicon-32.png",
    apple: "/icons/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#16171A",
  viewportFit: "cover",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={mono.variable} suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html:
              // Fixes theme-color for routes outside the dashboard shell, where
              // applyTheme never runs.
              "try{const t=localStorage.getItem('warden-theme');const v=t==='light'||t==='dark'?t:(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');document.documentElement.dataset.theme=v;document.querySelector('meta[name=theme-color]')?.setAttribute('content',v==='light'?'#f8fafc':'#16171a')}catch{}",
          }}
        />
      </head>
      <body>
        <ServiceWorkerRegistration />
        {children}
      </body>
    </html>
  );
}
