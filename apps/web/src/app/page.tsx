import Link from 'next/link';
import { FileStack, History, Lock, Quote, ScanSearch, Trash2 } from 'lucide-react';
import { Logo } from '@/components/logo';

const FEATURES = [
  {
    icon: Quote,
    title: 'Cited, or it says it does not know',
    body: 'Every claim links to the exact passage it came from. When your documents don’t contain the answer, Footnote tells you instead of guessing.',
  },
  {
    icon: Lock,
    title: 'Private by design',
    body: 'Your documents are only ever visible to you, enforced by the database itself, not just the app.',
  },
  {
    icon: History,
    title: 'Always the latest version',
    body: 'Upload a new version and answers switch to it the moment it is ready. Text from old versions is removed.',
  },
  {
    icon: FileStack,
    title: 'Built for messy PDFs',
    body: 'Multi-column layouts, tables that span pages and repeated headers are untangled before anything is indexed.',
  },
  {
    icon: ScanSearch,
    title: 'Know what you uploaded',
    body: 'Each document gets a short overview, key points and questions worth asking, plus warnings about suspicious content.',
  },
  {
    icon: Trash2,
    title: 'Delete means delete',
    body: 'Deleting a document removes the file, its extracted text and every answer that was built from it.',
  },
];

export default function Landing() {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Logo />
        <nav className="flex items-center gap-2 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 font-medium text-stone-600 hover:text-stone-900">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-xl bg-stone-900 px-4 py-2 font-medium text-white hover:bg-stone-800">
            Get started
          </Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 pb-20 pt-12 lg:grid-cols-[1.1fr_1fr] lg:pt-20">
          <div>
            <h1 className="font-serif text-5xl font-semibold leading-[1.05] tracking-tight text-stone-900 sm:text-6xl">
              Answers from your documents, with the receipts.
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-8 text-stone-600">
              Upload contracts, reports and policies, then ask questions in plain English. Every answer points to the
              passage it came from, so you can check it in seconds.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/signup"
                className="rounded-xl bg-stone-900 px-5 py-3 text-sm font-medium text-white hover:bg-stone-800"
              >
                Create a free account
              </Link>
              <Link
                href="/login"
                className="rounded-xl border border-stone-300 bg-white px-5 py-3 text-sm font-medium text-stone-800 hover:bg-stone-50"
              >
                I already have one
              </Link>
            </div>
          </div>

          <figure
            aria-label="Example answer"
            className="rounded-3xl border border-stone-200 bg-white p-6 shadow-xl shadow-stone-900/5"
          >
            <div className="ml-auto w-fit rounded-2xl bg-stone-100 px-4 py-2.5 text-sm text-stone-800">
              How much notice do we need to give to end the lease?
            </div>
            <div className="mt-5 text-[15px] leading-7 text-stone-800">
              Either party can end the lease with <strong>90 days’ written notice</strong>
              <Cite n={1} />. Notice given before the first anniversary takes effect only after month 12
              <Cite n={2} />.
            </div>
            <div className="mt-5 space-y-2">
              <Source
                n={1}
                title="Office lease agreement"
                meta="v2 · p. 14 · Termination"
                text="Either party may terminate this Lease by giving not less than ninety (90) days' written notice…"
              />
              <Source
                n={2}
                title="Office lease agreement"
                meta="v2 · p. 15 · Minimum term"
                text="No notice of termination shall take effect before the end of the twelfth month…"
              />
            </div>
          </figure>
        </section>

        <section className="border-t border-stone-200 bg-white">
          <div className="mx-auto grid max-w-6xl gap-x-10 gap-y-12 px-6 py-20 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <div key={title}>
                <div className="flex size-10 items-center justify-center rounded-xl bg-accent-50 text-accent-700">
                  <Icon className="size-5" aria-hidden />
                </div>
                <h2 className="mt-4 font-semibold text-stone-900">{title}</h2>
                <p className="mt-2 text-sm leading-6 text-stone-600">{body}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="mx-auto max-w-6xl px-6 py-8 text-sm text-stone-500">
        Footnote. Works with PDF, Word, text, Markdown and CSV files.
      </footer>
    </div>
  );
}

function Cite({ n }: { n: number }) {
  return (
    <span className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-accent-50 px-1 align-[2px] text-[11px] font-semibold text-accent-700 ring-1 ring-accent-200">
      {n}
    </span>
  );
}

function Source({ n, title, meta, text }: { n: number; title: string; meta: string; text: string }) {
  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50/60 px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-[13px]">
        <Cite n={n} />
        <span className="font-medium text-stone-800">{title}</span>
        <span className="text-stone-500">{meta}</span>
      </div>
      <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-stone-600">{text}</p>
    </div>
  );
}
