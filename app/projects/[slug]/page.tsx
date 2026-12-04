import Arrow from '@/components/Arrow'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getProjectPost, projectPosts } from '@/lib/projectPosts'
import { Bars, CodeBlock, Figures, ThesisPipeline } from './PostBlocks'

export const dynamicParams = false

export function generateStaticParams() {
  return projectPosts.map((p) => ({ slug: p.slug }))
}

export function generateMetadata({ params }: { params: { slug: string } }): Metadata {
  const post = getProjectPost(params.slug)
  if (!post) return {}
  return { title: post.title, description: post.subtitle }
}

const muted = 'text-[#6F6E69] dark:text-[#878580]'
const ink = 'text-[#100F0F] dark:text-[#CECDC3]'
const body = 'text-[#282726] dark:text-[#D4D2C9]'
const rule = 'border-[#E6E4D9] dark:border-[#282726]'

export default function ProjectPostPage({ params }: { params: { slug: string } }) {
  const post = getProjectPost(params.slug)
  if (!post) notFound()

  return (
    <article className="space-y-8">
      <Link href="/projects" className={`text-sm ${muted} hover:underline`}>
        <Arrow to="back" /> Projects
      </Link>

      <header className={`border-b ${rule} pb-6 space-y-3`}>
        <h1 className={`text-3xl font-bold tracking-tight ${ink}`}>{post.title}</h1>
        <p className={`text-sm ${muted}`}>{post.meta}</p>
        <p className={`text-lg leading-relaxed ${body} max-w-prose`}>{post.subtitle}</p>

        {post.facts && (
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4 pt-3">
            {post.facts.map((f) => (
              <div key={f.label}>
                <dt className={`text-2xl font-semibold tabular-nums ${ink}`}>{f.value}</dt>
                <dd className={`text-xs leading-snug ${muted}`}>{f.label}</dd>
              </div>
            ))}
          </dl>
        )}
      </header>

      <div className="space-y-10">
        {post.sections.map((section) => (
          <section key={section.heading} className="space-y-3">
            <h2 className={`text-xl font-semibold tracking-tight ${ink}`}>{section.heading}</h2>
            {section.paragraphs.map((para, i) => (
              <p key={i} className={`text-base leading-relaxed ${body} max-w-prose`}>
                {para}
              </p>
            ))}
            {section.bullets && (
              <ul className={`list-disc pl-5 space-y-1.5 text-base leading-relaxed ${body} max-w-prose marker:text-[#878580]`}>
                {section.bullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            )}
            {section.diagram === 'thesis-pipeline' && <ThesisPipeline />}
            {section.bars && <Bars bars={section.bars} />}
            {section.code && <CodeBlock code={section.code} />}
            {section.figures && <Figures figures={section.figures} />}
          </section>
        ))}
      </div>

      {post.links && (
        <footer className={`border-t ${rule} pt-5 flex flex-wrap gap-4 text-sm`}>
          {post.links.map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" className={`underline font-medium ${ink}`}>
              {l.label} <Arrow to="out" />
            </a>
          ))}
        </footer>
      )}
    </article>
  )
}
