"use client";

import React from "react";
import ReactMarkdown from "react-markdown";
import { normalizeTablesToLists, sanitizeBrTags } from "./chat-markdown";

export function ChatMarkdown({ content }: { content: string }) {
  const normalized = normalizeTablesToLists(sanitizeBrTags(content || ""));
  if (!normalized) {
    return <span>{content}</span>;
  }

  return (
    <div className="space-y-2.5 text-[13.5px] leading-relaxed text-slate-800">
      <ReactMarkdown
        components={{
          h1: ({ children }) => <div className="pt-1 text-sm font-bold text-slate-900">{children}</div>,
          h2: ({ children }) => <div className="pt-1 text-sm font-bold text-slate-900">{children}</div>,
          h3: ({ children }) => <div className="pt-0.5 text-[13.5px] font-bold text-slate-900">{children}</div>,
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="list-disc space-y-1.5 pl-5 text-slate-700">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal space-y-1.5 pl-5 text-slate-700">{children}</ol>,
          li: ({ children }) => <li>{children}</li>,
          strong: ({ children }) => <strong className="font-semibold text-slate-900">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          hr: () => <hr className="my-2 border-slate-200" />,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-sky-300 pl-3 text-slate-600">{children}</blockquote>
          ),
          code: ({ children }) => (
            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[12px] text-slate-800">
              {children}
            </code>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-sky-700 underline decoration-sky-400 underline-offset-2 hover:text-sky-900"
            >
              {children}
            </a>
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
