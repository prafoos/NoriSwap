import Link from "next/link";

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center px-5">
      <div className="surface w-full max-w-sm rounded-xl p-7 text-center">
        <p className="mono text-xs text-cyan-300">404 · GIWA SEPOLIA</p>
        <h1 className="mt-4 text-xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 text-sm text-slate-500">The requested NoriSwap page does not exist.</p>
        <Link href="/" className="primary-button mt-6">Back to NoriSwap</Link>
      </div>
    </main>
  );
}
