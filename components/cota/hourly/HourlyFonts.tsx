// The Hourly Board's two typefaces, loaded the way the Chip Board loads them;
// see app/cota/chips/page.tsx for why next/font is not used. One place, because
// every page that opens the board needs the same two links.
const FONTS =
  "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,600;12..96,800&family=JetBrains+Mono:wght@500;700&display=swap";

export function HourlyFonts() {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="stylesheet" href={FONTS} precedence="default" />
    </>
  );
}
