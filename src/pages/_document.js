import { Html, Head, Main, NextScript } from "next/document";

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        <meta name="theme-color" content="#f7f5e4" />
        <meta name="application-name" content="Widgetsflow Analytics" />
        <meta name="description" content="Self-hosted web, app and search analytics with an agent API for Widgetsflow's sites and apps." />
        <meta property="og:site_name" content="Widgetsflow Analytics" />
        <meta property="og:title" content="Widgetsflow Analytics" />
        <link rel="icon" href="/favicon.ico" sizes="32x32" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@500;600&family=Geist+Mono:wght@500&family=Hanken+Grotesk:wght@400;500;700&family=Young+Serif&display=swap" rel="stylesheet" />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
