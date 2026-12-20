import type { Metadata } from "next";

// /dime is the page shared from X, so it gets its own card title. The image
// and card type come from the root layout.
export const metadata: Metadata = {
  title: "Dime Que Si",
  openGraph: {
    title: "Dime Que Si - Unify34",
    description:
      "Claim Dime Que Si by Unify34 for free on EmpowerTours Hunt. No app, no seed phrase.",
    url: "/dime",
    // Setting openGraph here replaces the root's, image included, so the
    // image is repeated.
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
    title: "Dime Que Si - Unify34",
    description:
      "Claim Dime Que Si by Unify34 for free on EmpowerTours Hunt. No app, no seed phrase.",
    images: ["/og.png"],
  },
};

export default function DimeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
