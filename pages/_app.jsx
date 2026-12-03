import Head from 'next/head';
import '@/index.css';

export default function NextApp({ Component, pageProps }) {
  return (
    <>
      <Head>
        <title>Implemnt - AI-Powered Customer Success Platform</title>
        <link rel="icon" type="image/svg+xml" href="https://base44.com/logo_v2.svg" />
      </Head>
      <Component {...pageProps} />
      <noscript>
        <footer className="border-t border-slate-200 p-4 text-center text-sm text-slate-500">
          <a className="text-indigo-600" href="/">Implemnt</a>
          {' · '}
          <a className="text-indigo-600 underline" href="/privacy">Privacy Policy</a>
        </footer>
      </noscript>
    </>
  );
}
