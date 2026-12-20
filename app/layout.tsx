import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import "./globals.css";
import { HuntAuthProvider } from "@/lib/auth/HuntAuthProvider";
import { PostHogAnalytics } from "@/components/analytics/PostHogAnalytics";
import { ReferralCapture } from "@/components/referral/ReferralCapture";

export const metadata: Metadata = {
  title: {
    default: "EmpowerTours Hunt",
    template: "%s · EmpowerTours Hunt",
  },
  description:
    "A GPS game. Walk your city, find rewards, get paid in real MON. No app to install, no seed phrase.",
  applicationName: "Hunt",
  // Link previews on X and elsewhere. Absolute URLs are required in cards, so
  // metadataBase anchors /og.png to the public game host.
  metadataBase: new URL("https://hunt.empowertours.xyz"),
  openGraph: {
    type: "website",
    siteName: "EmpowerTours Hunt",
    title: "EmpowerTours Hunt",
    description:
      "A GPS game. Walk your city, find rewards, get paid in real MON. No app to install, no seed phrase.",
    url: "/",
    images: [
      {
        url: "/og.png",
        width: 1200,
        height: 630,
        alt: "EmpowerTours Hunt",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "EmpowerTours Hunt",
    description:
      "A GPS game. Walk your city, find rewards, get paid in real MON. No app to install, no seed phrase.",
    images: ["/og.png"],
  },
  appleWebApp: {
    capable: true,
    title: "Hunt",
    // Lets the scope run under the status bar instead of a grey letterbox.
    statusBarStyle: "black-translucent",
  },
  formatDetection: { telephone: false, address: false, email: false },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  // A hunt page is per-player state behind auth; nothing here should be
  // crawled or cached by an intermediary.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#03080a",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  // The scope is edge-to-edge; without this the notch letterboxes it.
  viewportFit: "cover",
  // Outdoor one-handed use: a pinch-zoom in a pocket must not strand the
  // player on a zoomed viewport, but pinch is left available for the reveal
  // photo. Cap rather than lock.
  maximumScale: 5,
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Resolved in i18n/request.ts: manual choice, then edge country header, then
  // a geo-IP lookup, then Accept-Language, then Spanish.
  const locale = await getLocale();

  return (
    // `lang` is not decoration. It picks the hyphenation and the voice a screen
    // reader uses, and a Spanish page announced by an English voice is close to
    // unusable. It was hardcoded "en" before this.
    <html lang={locale}>
      <body className="bg-void text-ink font-sans antialiased">
        <NextIntlClientProvider>
          <HuntAuthProvider>
            {/* Inert unless NEXT_PUBLIC_POSTHOG_KEY is set. Inside the auth
                provider so it can see sign-in, which is one of the six events
                — it reads auth.status only, never the wallet. */}
            <PostHogAnalytics />
            <ReferralCapture />
            {children}
          </HuntAuthProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
