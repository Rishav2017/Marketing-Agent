import ReactMarkdown from "react-markdown";

/**
 * Renders article Markdown as HTML. Draft text is derived from third-party
 * web pages, so raw HTML in it is never rendered, and links open safely.
 */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="article">
      <ReactMarkdown
        skipHtml
        components={{
          a: ({ href, children: label }) => (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
              {label}
            </a>
          ),
          // Images would load from arbitrary third-party hosts; show the alt text instead.
          img: ({ alt }) => <span className="muted">[image: {alt}]</span>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
